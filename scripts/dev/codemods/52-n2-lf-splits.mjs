#!/usr/bin/env node
/**
 * Route a pin-counted newline split under scripts/ through splitLines or runlib.split_lines.
 * Dry-run is the default. From the repo root:
 *   node scripts/dev/codemods/52-n2-lf-splits.mjs [--write]
 * The split inside splitLines / runlib.split_lines stays, so it still counts for lf-only-splits.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative } from 'node:path'
import { codeMask, expressionStart } from './89c-split-lines.mjs'
import { splitLines } from '../../lib/splitLines.mjs'

const exts = new Set(['.mjs', '.cjs', '.js', '.jsx', '.ts', '.tsx', '.py'])
const skipDirs = new Set(['node_modules', '.git', 'coverage', 'dist', '__pycache__'])

function pattern(source) {
  return new RegExp(source, 'gu')
}

/** Quote form of a newline split, the characters the pin counts. */
function stringSplitPattern() {
  return pattern(String.raw`\.split\(\s*['"]\\n['"]\s*\)`)
}

/** Slash-n regex form with flags gimsuy, the other JS form the pin counts. */
function regexSplitPattern() {
  return pattern(String.raw`\.split\(\s*/\\n/[gimsuy]*\s*\)`)
}

function stripSplit(raw) {
  return raw.replace(new RegExp(String.raw`\.split\(\s*(?:['"]\\n['"]|/\\n/[gimsuy]*)\s*\)$`, 'u'), '')
}

function jsOwnerRange(text) {
  const start = text.search(/export function splitLines\s*\(/u)
  if (start < 0) return null
  const mask = codeMask(text, false)
  const open = text.indexOf('{', start)
  if (open < 0) return null
  let depth = 0
  for (let i = open; i < text.length; i += 1) {
    if (!mask[i]) continue
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return [start, i + 1]
    }
  }
  return [start, text.length]
}

function pyOwnerRange(text) {
  const found = /^def split_lines\b/mu.exec(text)
  if (!found) return null
  let i = text.indexOf('\n', found.index)
  if (i < 0) return [found.index, text.length]
  i += 1
  while (i < text.length) {
    const nl = text.indexOf('\n', i)
    const line = text.slice(i, nl < 0 ? text.length : nl)
    if (line !== '' && !line.startsWith(' ') && !line.startsWith('\t') && !line.startsWith('#')) {
      return [found.index, i]
    }
    if (nl < 0) return [found.index, text.length]
    i = nl + 1
  }
  return [found.index, text.length]
}

function hasSplitLinesImport(text) {
  return /import\s*\{[^}]*\bsplitLines\b[^}]*\}\s*from\s*['"][^'"]*splitLines\.mjs['"]/u.test(text)
}

function importLine(file) {
  const specRel = relative(dirname(file), 'scripts/lib/splitLines.mjs').replaceAll('\\', '/')
  const spec = specRel.startsWith('.') ? specRel : `./${specRel}`
  return `import { splitLines } from '${spec}'\n`
}

function insertPythonImport(text) {
  let i = 0
  if (text.startsWith('#!') || text.startsWith('#')) {
    const nl = text.indexOf('\n')
    i = nl < 0 ? text.length : nl + 1
  }
  while (i < text.length) {
    const nl = text.indexOf('\n', i)
    const line = text.slice(i, nl < 0 ? text.length : nl)
    if (line.startsWith('import ') || line.startsWith('from ') || line.trim() === '') {
      if (nl < 0) return `${text}\nimport runlib\n`
      i = nl + 1
      continue
    }
    break
  }
  return `${text.slice(0, i)}import runlib\n${text.slice(i)}`
}

/**
 * @returns {{ text: string, replacements: number } | { error: string }}
 */
export function rewriteSource(file, text) {
  const python = file.endsWith('.py')
  const norm = file.replaceAll('\\', '/')
  const inRunlib = norm.endsWith('scripts/run/runlib.py')
  const mask = codeMask(text, python)
  const owner = python ? (inRunlib ? pyOwnerRange(text) : null) : (norm.endsWith('scripts/lib/splitLines.mjs') ? jsOwnerRange(text) : null)
  const patterns = [stringSplitPattern()]
  if (!python) patterns.push(regexSplitPattern())
  const matches = []
  for (const splitPattern of patterns) {
    let found
    while ((found = splitPattern.exec(text))) {
      if (!mask[found.index]) continue
      if (owner && found.index >= owner[0] && found.index < owner[1]) continue
      let cursor = found.index - 1
      while (cursor >= 0 && /\s/u.test(text[cursor])) cursor -= 1
      if (text[cursor] === '?') {
        return { error: `${file}: optional chain at ${splitLines(text.slice(0, found.index)).length}` }
      }
      const start = expressionStart(text, mask, found.index - 1)
      if (start < 0) return { error: `${file}: no receiver at ${splitLines(text.slice(0, found.index)).length}` }
      matches.push({ start, end: found.index + found[0].length })
    }
  }
  if (!matches.length) return { text, replacements: 0 }
  let next = text
  for (const match of matches.sort((a, b) => b.start - a.start)) {
    const raw = next.slice(match.start, match.end)
    const expr = stripSplit(raw)
    if (expr === raw) return { error: `${file}: split suffix did not strip` }
    const call = python
      ? (inRunlib ? `split_lines(${expr})` : `runlib.split_lines(${expr})`)
      : `splitLines(${expr})`
    next = `${next.slice(0, match.start)}${call}${next.slice(match.end)}`
  }
  if (!python && !hasSplitLinesImport(next)) {
    const shebang = next.startsWith('#!') ? next.indexOf('\n') + 1 : 0
    next = `${next.slice(0, shebang)}${importLine(file)}${next.slice(shebang)}`
  }
  if (python && !inRunlib && !/^import runlib\b/mu.test(next)) next = insertPythonImport(next)
  return { text: next, replacements: matches.length }
}

export function scriptFiles(root = 'scripts') {
  const out = []
  function walk(dir) {
    for (const name of readdirSync(dir)) {
      if (skipDirs.has(name)) continue
      const path = join(dir, name)
      if (statSync(path).isDirectory()) {
        walk(path)
        continue
      }
      if (exts.has(extname(name))) out.push(path)
    }
  }
  walk(root)
  return out
}

/** Read scripts/ and report rewrites. Writes only when `write` is true. */
export function applyScripts(root = 'scripts', { write = false } = {}) {
  const errors = []
  const changed = []
  let replacements = 0
  for (const file of scriptFiles(root)) {
    const original = readFileSync(file, 'utf8')
    const result = rewriteSource(file, original)
    if (result.error) {
      errors.push(result.error)
      continue
    }
    if (!result.replacements || result.text === original) continue
    replacements += result.replacements
    changed.push(file)
    if (write) writeFileSync(file, result.text)
  }
  return { filesChanged: changed.length, replacements, errors, changed }
}

function main() {
  const write = process.argv.includes('--write')
  const result = applyScripts('scripts', { write })
  console.log(`${write ? 'wrote' : 'would change'} ${result.filesChanged} files, ${result.replacements} splits`)
  if (result.errors.length) {
    console.error(result.errors.join('\n'))
    process.exit(1)
  }
}

if (import.meta.main) main()
