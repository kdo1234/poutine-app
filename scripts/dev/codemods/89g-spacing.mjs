#!/usr/bin/env node
/**
 * Item 89g: exact spacing lengths become space-scale tokens.
 * Margin, padding, gap, and inset (and their longhands) whose length is exactly
 * 2, 4, 6, 8, 10, 12, or 16px (16px since L2575). Not width, height, font size, radius, border width,
 * shadow, z-index, position offsets, or 1, 3, 5, or 7px. Not a length inside
 * var() (existing tokens and their fallbacks stay), and not a negative length.
 * src/styles/app-lock.css is skipped: that screen is not under .app-shell, where
 * the tokens are declared, so a var() there would not resolve.
 * Dry run by default; pass --write to apply.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { splitLines } from '../../lib/splitLines.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')

const tokenFor = {
  2: '--space-0-5',
  4: '--space-1',
  6: '--space-1-5',
  8: '--space-2',
  10: '--space-2-5',
  12: '--space-3',
  16: '--space-4',
}

const physical = ['top', 'right', 'bottom', 'left']
const logical = ['inline-start', 'inline-end', 'block-start', 'block-end', 'inline', 'block']
const propNames = new Set(['gap', 'row-gap', 'column-gap'])
for (const base of ['padding', 'margin', 'inset']) {
  propNames.add(base)
  for (const side of logical) propNames.add(`${base}-${side}`)
  if (base !== 'inset') {
    for (const side of physical) propNames.add(`${base}-${side}`)
  }
}
for (const name of [...propNames]) propNames.add(name.replace(/-([a-z])/gu, (_, c) => c.toUpperCase()))
const propsByLength = [...propNames].sort((a, b) => b.length - a.length)

/** Lock screen and quit cover sit on document.body, outside .app-shell. */
export function spacingCodemodIncludes(rel) {
  const normalized = rel.split(path.sep).join('/')
  if (normalized === 'src/styles/app-lock.css') return false
  if (normalized.startsWith('src/') && normalized.endsWith('.css')) return true
  if (!normalized.startsWith('src/') || normalized.includes('.generated.')) return false
  if (normalized.startsWith('src/tests/') || normalized.includes('.test.')) return false
  return normalized.endsWith('.ts') || normalized.endsWith('.tsx')
}

function boundaryOk(source, index) {
  if (index === 0) return true
  return !/[\w-]/u.test(source[index - 1])
}

function matchProp(source, index) {
  for (const name of propsByLength) {
    if (!source.startsWith(name, index)) continue
    if (!/^\s*:/u.test(source.slice(index + name.length))) continue
    return name
  }
  return null
}

function skipQuoted(source, index) {
  const quote = source[index]
  let i = index + 1
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2
      continue
    }
    if (source[i] === quote) return i + 1
    if (quote === '`' && source.startsWith('${', i)) {
      i = skipBalanced(source, i + 2, '{', '}')
      continue
    }
    i += 1
  }
  return source.length
}

function skipBalanced(source, index, open, close) {
  let depth = 1
  let i = index
  while (i < source.length && depth > 0) {
    if (source[i] === '"' || source[i] === "'" || source[i] === '`') {
      i = skipQuoted(source, i)
      continue
    }
    if (source[i] === open) depth += 1
    else if (source[i] === close) depth -= 1
    i += 1
  }
  return i
}

function skipCall(source, index) {
  const open = source.indexOf('(', index)
  if (open < 0) return index
  return skipBalanced(source, open + 1, '(', ')')
}

/** Replace exact positive lengths. Leaves var() fallbacks and negatives alone. */
export function replaceSpacingLengths(value) {
  let i = 0
  let out = ''
  let count = 0
  while (i < value.length) {
    if (value.startsWith('/*', i)) {
      const end = value.indexOf('*/', i + 2)
      const j = end < 0 ? value.length : end + 2
      out += value.slice(i, j)
      i = j
      continue
    }
    if (value.startsWith('${', i)) {
      const j = skipBalanced(value, i + 2, '{', '}')
      out += value.slice(i, j)
      i = j
      continue
    }
    if (value[i] === '"' || value[i] === "'" || value[i] === '`') {
      const j = skipQuoted(value, i)
      out += value.slice(i, j)
      i = j
      continue
    }
    if (value.startsWith('var(', i)) {
      const j = skipCall(value, i)
      out += value.slice(i, j)
      i = j
      continue
    }
    const match = /^(?:16|12|10|8|6|4|2)px\b/u.exec(value.slice(i))
    const preceded = i > 0 ? value[i - 1] : ''
    if (match && !/[\w.-]/u.test(preceded)) {
      out += `var(${tokenFor[match[0].slice(0, -2)]})`
      count += 1
      i += match[0].length
      continue
    }
    out += value[i]
    i += 1
  }
  return { value: out, count }
}

function readCssValue(source, index) {
  let depth = 0
  let quote = ''
  let i = index
  while (i < source.length) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === quote) quote = ''
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      i += 1
      continue
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')' && depth > 0) depth -= 1
    else if (depth === 0 && (ch === ';' || ch === '}')) break
    i += 1
  }
  return { end: i, text: source.slice(index, i) }
}

function replaceJsStringValue(source, index) {
  const end = skipQuoted(source, index)
  const raw = source.slice(index, end)
  const quote = raw[0]
  const closed = raw.endsWith(quote) && raw.length > 1
  const body = closed ? raw.slice(1, -1) : raw.slice(1)
  const replaced = replaceSpacingLengths(body)
  return {
    end,
    text: quote + replaced.value + (closed ? quote : ''),
    count: replaced.count,
  }
}

/**
 * @param {string} source
 * @param {{ syntax?: 'css' | 'js' }} [options]
 */
export function replaceSpacing(source, options = {}) {
  const syntax = options.syntax ?? 'css'
  let i = 0
  let out = ''
  let count = 0
  while (i < source.length) {
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2)
      const j = end < 0 ? source.length : end + 2
      out += source.slice(i, j)
      i = j
      continue
    }
    if (syntax === 'js' && source.startsWith('//', i)) {
      const end = source.indexOf('\n', i)
      const j = end < 0 ? source.length : end
      out += source.slice(i, j)
      i = j
      continue
    }
    if (syntax === 'js' && (source[i] === '"' || source[i] === "'")) {
      // JSX text uses apostrophes (output's). A quote after a letter is not a JS string.
      if (source[i] === "'" && i > 0 && /[A-Za-z0-9]/u.test(source[i - 1])) {
        out += source[i]
        i += 1
        continue
      }
      const end = skipQuoted(source, i)
      const raw = source.slice(i, end)
      const body = raw.slice(1, raw.endsWith(raw[0]) ? -1 : undefined)
      const after = /^\s*:/u.exec(source.slice(end))
      if (after && propNames.has(body) && boundaryOk(source, i)) {
        const valueStart = end + after[0].length
        const ws = /^\s*/u.exec(source.slice(valueStart))[0]
        const k = valueStart + ws.length
        out += raw + after[0]
        if (source[k] === "'" || source[k] === '"' || source[k] === '`') {
          const replaced = replaceJsStringValue(source, k)
          out += source.slice(valueStart, k) + replaced.text
          count += replaced.count
          i = replaced.end
          continue
        }
        i = valueStart
        continue
      }
      out += raw
      i = end
      continue
    }
    if (syntax === 'css' && (source[i] === '"' || source[i] === "'")) {
      const j = skipQuoted(source, i)
      out += source.slice(i, j)
      i = j
      continue
    }
    const prop = matchProp(source, i)
    if (prop && boundaryOk(source, i)) {
      const colon = /^\s*:/u.exec(source.slice(i + prop.length))
      const colonEnd = i + prop.length + colon[0].length
      out += source.slice(i, colonEnd)
      if (syntax === 'js') {
        const ws = /^\s*/u.exec(source.slice(colonEnd))[0]
        const k = colonEnd + ws.length
        if (source[k] === "'" || source[k] === '"' || source[k] === '`') {
          const replaced = replaceJsStringValue(source, k)
          out += ws + replaced.text
          count += replaced.count
          i = replaced.end
          continue
        }
        i = colonEnd
        continue
      }
      const value = readCssValue(source, colonEnd)
      const replaced = replaceSpacingLengths(value.text)
      out += replaced.value
      count += replaced.count
      i = value.end
      continue
    }
    out += source[i]
    i += 1
  }
  return { source: out, count }
}

function filesUnder(dir, acc) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) filesUnder(full, acc)
    else acc.push(full)
  }
  return acc
}

function suspiciousSelectors(before, after) {
  const oldLines = splitLines(before)
  const newLines = splitLines(after)
  let selector = ''
  const hits = []
  for (let i = 0; i < oldLines.length; i += 1) {
    if (oldLines[i].includes('{')) selector = oldLines[i].trim()
    if (oldLines[i] === newLines[i]) continue
    if (/app-lock|app-quit|^(html|body|:root|\*)\b/u.test(selector)) {
      hits.push(`${i + 1} ${selector} :: ${oldLines[i].trim()} -> ${newLines[i].trim()}`)
    }
  }
  return hits
}

function main() {
  const files = filesUnder(path.join(repoRoot, 'src'), [])
  let changed = 0
  let replacements = 0
  const suspicious = []
  for (const file of files) {
    const rel = path.relative(repoRoot, file)
    if (!spacingCodemodIncludes(rel)) continue
    const syntax = file.endsWith('.css') ? 'css' : 'js'
    const source = fs.readFileSync(file, 'utf8')
    const next = replaceSpacing(source, { syntax })
    if (next.count === 0) continue
    changed += 1
    replacements += next.count
    suspicious.push(...suspiciousSelectors(source, next.source).map((line) => `${rel}:${line}`))
    if (write) fs.writeFileSync(file, next.source)
  }
  console.log(`${write ? 'wrote' : 'would write'} ${changed} files, ${replacements} lengths`)
  if (suspicious.length > 0) {
    console.log(`suspicious ${suspicious.length}`)
    for (const line of suspicious) console.log(line)
  }
}

if (import.meta.main) main()
