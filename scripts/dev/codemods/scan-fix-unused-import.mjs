// Removes named imports that eslint reports as unused. Reads `eslint -f json` output from a file.
// Usage: node scan-fix-unused-import.mjs <eslint.json> [--dry-run]
import fs from 'node:fs'
import { splitLines } from '../../lib/splitLines.mjs'
const [, , jsonPath, flag] = process.argv
const results = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
let edits = 0
for (const file of results) {
  const hits = file.messages.filter((m) => m.ruleId === '@typescript-eslint/no-unused-vars' && /^'(\w+)' is defined but never used/.test(m.message))
  if (!hits.length) continue
  const text = fs.readFileSync(file.filePath, 'utf8')
  const lines = splitLines(text)
  for (const m of hits) {
    const name = /^'(\w+)'/.exec(m.message)[1]
    const i = m.line - 1
    if (!/^\s*(import\b|(type\s+)?\w+,?\s*$)/.test(lines[i]) && !/\b(type\s+)?\w+\b/.test(lines[i])) continue
    const re = new RegExp(`(\\btype\\s+)?\\b${name}\\b\\s*,?\\s?`)
    if (!/import|^\s+(type\s+)?\w+,?\s*$/.test(lines[i])) continue
    lines[i] = lines[i].replace(re, '')
    edits++
  }
  let out = lines.join('\n')
  out = out.replace(/^import (type )?\{\s*\} from '[^']+'\n/gm, '')
  out = out.replace(/^import (type )?\{[^\S\n]*\n\s*\} from '[^']+'\n/gm, '')
  out = out.replace(/,(\s*)\}/g, (s, w) => (s.includes('\n') ? s : ` }`)).replace(/\{ +,/g, '{')
  if (flag !== '--dry-run') fs.writeFileSync(file.filePath, out)
}
process.stdout.write(`${edits} edits\n`)
