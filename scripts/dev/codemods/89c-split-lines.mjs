#!/usr/bin/env node
/**
 * One-shot: route a newline split under scripts/ through splitLines or runlib.split_lines.
 * Run from the repo root: node scripts/dev/codemods/89c-split-lines.mjs [--write]
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { splitLines } from '../../lib/splitLines.mjs'

const lineSplit = /\.split\(\s*['"]\\n['"]\s*\)/g
const write = process.argv.includes('--write')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(?:mjs|cjs|js|py)$/.test(name)) out.push(path)
  }
  return out
}

function prevNonSpace(text, index) {
  let i = index - 1
  while (i >= 0 && /\s/.test(text[i])) i -= 1
  return i >= 0 ? text[i] : ''
}

/** Consume a JS regex literal starting at the slash. Returns the index after its flags. */
function skipRegex(text, slash) {
  let i = slash + 1
  let klass = false
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '\n') return slash + 1
    if (klass) {
      if (ch === ']') klass = false
      i += 1
      continue
    }
    if (ch === '[') {
      klass = true
      i += 1
      continue
    }
    if (ch === '/') {
      i += 1
      while (i < text.length && /[a-z]/iu.test(text[i])) i += 1
      return i
    }
    i += 1
  }
  return i
}

/** 1 where the index is code, not a comment or string. A template `${}` is code. */
export function codeMask(text, python) {
  const mask = new Uint8Array(text.length)
  const frames = [{ state: 'code', braces: 0, interp: false }]
  let i = 0
  while (i < text.length) {
    const frame = frames[frames.length - 1]
    const ch = text[i]
    const next = text[i + 1]
    if (frame.state === 'code') {
      if (!python && ch === '/' && next === '/') {
        frames.push({ state: 'line', braces: 0, interp: false })
        i += 2
        continue
      }
      if (!python && ch === '/' && next === '*') {
        frames.push({ state: 'block', braces: 0, interp: false })
        i += 2
        continue
      }
      if (!python && ch === '/' && '(=,[{:!&|?+-*%~^;'.includes(prevNonSpace(text, i))) {
        i = skipRegex(text, i)
        continue
      }
      if (python && ch === '#') {
        frames.push({ state: 'line', braces: 0, interp: false })
        i += 1
        continue
      }
      if (ch === "'" || ch === '"') {
        frames.push({ state: ch, braces: 0, interp: false })
        i += 1
        continue
      }
      if (!python && ch === '`') {
        frames.push({ state: 'tick', braces: 0, interp: false })
        i += 1
        continue
      }
      if (frame.interp && ch === '{') frame.braces += 1
      if (frame.interp && ch === '}') {
        frame.braces -= 1
        if (frame.braces === 0) {
          frames.pop()
          i += 1
          continue
        }
      }
      mask[i] = 1
      i += 1
      continue
    }
    if (frame.state === 'line') {
      if (ch === '\n') frames.pop()
      i += 1
      continue
    }
    if (frame.state === 'block') {
      if (ch === '*' && next === '/') {
        frames.pop()
        i += 2
        continue
      }
      i += 1
      continue
    }
    if (frame.state === 'tick') {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '`') {
        frames.pop()
        i += 1
        continue
      }
      if (ch === '$' && next === '{') {
        frames.push({ state: 'code', braces: 1, interp: true })
        i += 2
        continue
      }
      i += 1
      continue
    }
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === frame.state) frames.pop()
    i += 1
  }
  return mask
}

function matchBack(text, mask, closeIndex) {
  const open = text[closeIndex] === ')' ? '(' : text[closeIndex] === ']' ? '[' : '{'
  let depth = 0
  for (let i = closeIndex; i >= 0; i -= 1) {
    if (!mask[i]) continue
    const ch = text[i]
    if (ch === text[closeIndex]) depth += 1
    else if (ch === open) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function skipSpace(text, index) {
  let i = index
  while (i >= 0 && /\s/.test(text[i])) i -= 1
  return i
}

/** Start index of the expression that ends at `end` (inclusive), or -1. */
export function expressionStart(text, mask, end) {
  let i = skipSpace(text, end)
  if (i < 0) return -1
  const ch = text[i]
  if (ch === "'" || ch === '"' || ch === '`') {
    let j = i - 1
    while (j >= 0) {
      if (text[j] === ch) {
        let slashes = 0
        let k = j - 1
        while (k >= 0 && text[k] === '\\') {
          slashes += 1
          k -= 1
        }
        if (slashes % 2 === 0) {
          while (j > 0 && /[frubFRUB]/u.test(text[j - 1])) j -= 1
          return consumePrefix(text, mask, j)
        }
      }
      j -= 1
    }
    return -1
  }
  if (!mask[i]) return -1
  if (ch === ')' || ch === ']' || ch === '}') {
    const open = matchBack(text, mask, i)
    if (open < 0) return -1
    return consumePrefix(text, mask, open)
  }
  if (/[\w$]/.test(ch)) {
    while (i > 0 && mask[i - 1] && /[\w$]/.test(text[i - 1])) i -= 1
    return consumePrefix(text, mask, i)
  }
  if (ch === '"' || ch === "'" || ch === '`') return -1
  return -1
}

const notACallee = new Set(['return', 'in', 'of', 'await', 'yield', 'new', 'typeof', 'void', 'delete', 'case', 'throw', 'if', 'while', 'for', 'switch', 'catch', 'else', 'and', 'or', 'not', 'lambda', 'with', 'as', 'from', 'import', 'elif', 'except', 'raise', 'assert', 'del', 'class', 'def', 'try', 'finally', 'const', 'let', 'var'])

function consumePrefix(text, mask, start) {
  let i = skipSpace(text, start - 1)
  if ((text[start] === '(' || text[start] === '[') && i >= 0 && mask[i] && /[\w$]/u.test(text[i])) {
    let wordEnd = i + 1
    while (i > 0 && mask[i - 1] && /[\w$]/u.test(text[i - 1])) i -= 1
    const word = text.slice(i, wordEnd)
    if (!notACallee.has(word)) {
      start = i
      i = skipSpace(text, start - 1)
    }
  }
  if (i >= 0 && text[i] === '.') {
    let dot = i
    if (dot > 0 && text[dot - 1] === '?') dot -= 1
    const before = skipSpace(text, dot - 1)
    const inner = expressionStart(text, mask, before)
    if (inner >= 0) return inner
  }
  if (i >= 2 && text.slice(i - 2, i + 1) === 'new' && (i < 3 || !/[\w$]/.test(text[i - 3]))) return i - 2
  return start
}

function importLine(file, python, inRunlib) {
  if (python) return inRunlib ? '' : null
  const rel = relative(dirname(file), 'scripts/lib/splitLines.mjs').split('\\').join('/')
  const spec = rel.startsWith('.') ? rel : `./${rel}`
  return `import { splitLines } from '${spec}'\n`
}

/**
 * @returns {{ text: string, replacements: number } | { error: string }}
 */
export function rewriteSource(file, text) {
  const python = file.endsWith('.py')
  const inRunlib = file.split('\\').join('/').endsWith('scripts/run/runlib.py')
  const mask = codeMask(text, python)
  const matches = []
  lineSplit.lastIndex = 0
  let found
  while ((found = lineSplit.exec(text))) {
    if (!mask[found.index]) continue
    const start = expressionStart(text, mask, found.index - 1)
    if (start < 0) return { error: `${file}: no receiver at ${splitLines(text.slice(0, found.index)).length}` }
    matches.push({ start, end: found.index + found[0].length, call: text.slice(start, found.index) })
  }
  if (!matches.length) return { text, replacements: 0 }
  let next = text
  for (const match of matches.sort((a, b) => b.start - a.start)) {
    const expr = next.slice(match.start, match.end).replace(/\.split\(\s*['"]\\n['"]\s*\)$/u, '')
    const call = python
      ? (inRunlib ? `split_lines(${expr})` : `runlib.split_lines(${expr})`)
      : `splitLines(${expr})`
    next = next.slice(0, match.start) + call + next.slice(match.end)
  }
  if (!python && !next.includes('splitLines }') && !next.includes("from './splitLines.mjs'") && !next.includes('lib/splitLines.mjs')) {
    const line = importLine(file, false, false)
    const shebang = next.startsWith('#!') ? next.indexOf('\n') + 1 : 0
    next = next.slice(0, shebang) + line + next.slice(shebang)
  }
  if (python && !inRunlib && !/^import runlib\b/m.test(next) && !/^import runlib\b/m.test(text)) {
    const lines = splitLines(next)
    let at = 0
    if (lines[0].startsWith('#!') || lines[0].startsWith('#')) at = 1
    while (at < lines.length && (lines[at].startsWith('import ') || lines[at].startsWith('from ') || lines[at].trim() === '')) at += 1
    lines.splice(at, 0, 'import runlib')
    next = lines.join('\n')
  }
  return { text: next, replacements: matches.length }
}

function main() {
  const files = walk('scripts').filter((file) => !file.endsWith('scripts/lib/splitLines.mjs') && !file.endsWith(`${join('lib', 'splitLines.mjs')}`))
  let filesChanged = 0
  let replacements = 0
  const errors = []
  const inString = []
  for (const file of files) {
    if (file.endsWith('89c-split-lines.mjs') || file.endsWith('89c-split-lines.test.mjs')) continue
    const original = readFileSync(file, 'utf8')
    const python = file.endsWith('.py')
    const mask = codeMask(original, python)
    lineSplit.lastIndex = 0
    let found
    while ((found = lineSplit.exec(original))) {
      if (!mask[found.index]) {
        const lineNo = splitLines(original.slice(0, found.index)).length
        inString.push(`${file}:${lineNo}`)
      }
    }
    const result = rewriteSource(file, original)
    if (result.error) {
      errors.push(result.error)
      continue
    }
    if (!result.replacements || result.text === original) continue
    filesChanged += 1
    replacements += result.replacements
    if (write) writeFileSync(file, result.text)
  }
  console.log(`${write ? 'wrote' : 'would change'} ${filesChanged} files, ${replacements} splits`)
  if (inString.length) console.log(`in a string or comment: ${inString.length}\n${inString.slice(0, 30).join('\n')}`)
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exit(1)
  }
}

if (import.meta.main) main()
