#!/usr/bin/env node
/**
 * SCAN-REGEX-A: trailing/leading trim regexes (`x.replace(/\/+$/u, '')` and kin) become
 * trimTrailingAny / trimLeadingAny from src/domain/trailingTrim.ts, and `/\s+$/` becomes trimEnd().
 * Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/scan-regex-a-trim-edges.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { splitLines } from '../../lib/splitLines.mjs'

const files = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const write = process.argv.includes('--write')
const recv = String.raw`([\w.]+(?:\([^()]*\))?)`
const rules = [
  { re: new RegExp(`${recv}\\.replace\\(/\\\\/\\+\\$/u?, ''\\)`, 'g'), to: (m, r) => `trimTrailingAny(${r}, '/')`, fn: 'trimTrailingAny' },
  { re: new RegExp(`${recv}\\.replace\\(/\\^\\\\/\\+/u?, ''\\)`, 'g'), to: (m, r) => `trimLeadingAny(${r}, '/')`, fn: 'trimLeadingAny' },
  { re: new RegExp(`${recv}\\.replace\\(/\\[ \\\\t\\]\\+\\$/u?, ''\\)`, 'g'), to: (m, r) => `trimTrailingAny(${r}, ' \\t')`, fn: 'trimTrailingAny' },
  { re: new RegExp(`${recv}\\.replace\\(/\\[\\.,\\]\\+\\$/u?, ''\\)`, 'g'), to: (m, r) => `trimTrailingAny(${r}, '.,')`, fn: 'trimTrailingAny' },
  { re: new RegExp(`${recv}\\.replace\\(/\\\\n\\+\\$/u?, ''\\)`, 'g'), to: (m, r) => `trimTrailingAny(${r}, '\\n')`, fn: 'trimTrailingAny' },
  { re: new RegExp(`${recv}\\.replace\\(/\\[\\\\\\\\/\\]\\+\\$/u?, ''\\)`, 'g'), to: (m, r) => `trimTrailingAny(${r}, '\\\\/')`, fn: 'trimTrailingAny' },
  { re: new RegExp(`${recv}\\.replace\\(/\\\\s\\+\\$/u?, ''\\)`, 'g'), to: (m, r) => `${r}.trimEnd()`, fn: null },
]

for (const file of files) {
  let text = fs.readFileSync(file, 'utf8')
  const used = new Set()
  let count = 0
  for (const rule of rules) {
    text = text.replace(rule.re, (...a) => {
      count += 1
      if (rule.fn) used.add(rule.fn)
      return rule.to(...a)
    })
  }
  if (count === 0) continue
  if (used.size > 0) {
    const lines = splitLines(text)
    let last = -1
    for (let i = 0; i < lines.length; i += 1) {
      if (/^import .* from '|^\} from '|^import '/u.test(lines[i])) last = i
      else if (/^(?:export |const |function |type |interface |\/\*\*)/u.test(lines[i]) && last >= 0) break
    }
    if (last < 0) {
      process.stdout.write(`${file}: no import line, add it by hand\n`)
      continue
    }
    const rel = path.relative(path.dirname(file), 'src/domain/trailingTrim').replace(/\\/gu, '/')
    const spec = rel.startsWith('.') ? rel : `./${rel}`
    lines.splice(last + 1, 0, `import { ${[...used].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join(', ')} } from '${spec}'`)
    text = lines.join('\n')
  }
  process.stdout.write(`${file}: ${count} rewrite(s)\n`)
  if (write) fs.writeFileSync(file, text)
}
