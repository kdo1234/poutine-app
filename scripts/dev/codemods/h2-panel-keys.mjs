#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
import { stripTrailing } from '../../lib/textTails.mjs'
// H2: delete `component` and `module` under `[panel]` in kinds/*.kind.toml, and the `[panel]`
// header when that table then has no keys. A comment that only introduced the empty table stays
// with the following section.
// Usage: node scripts/dev/codemods/h2-panel-keys.mjs [--dry-run]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dryRun = process.argv.includes('--dry-run')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const dir = path.join(root, 'kinds')

export function stripPanelKeys(text) {
  const lines = splitLines(text)
  const out = []
  let removed = 0
  let i = 0
  while (i < lines.length) {
    if (lines[i] !== '[panel]') { out.push(lines[i]); i += 1; continue }
    const body = []
    i += 1
    while (i < lines.length && !lines[i].startsWith('[')) { body.push(lines[i]); i += 1 }
    const kept = []
    for (const line of body) {
      if (/^component\s*=/u.test(line) || /^module\s*=/u.test(line)) { removed += 1; continue }
      kept.push(line)
    }
    const meaningful = kept.some((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    if (!meaningful) {
      const comments = kept.filter((line) => line.trim().startsWith('#'))
      if (comments.length) {
        if (out.length && out.at(-1) !== '') out.push('')
        out.push(...comments)
        out.push('')
      }
      continue
    }
    while (kept.length && kept[0].trim() === '') kept.shift()
    while (kept.length && kept.at(-1).trim() === '') kept.pop()
    out.push('[panel]')
    out.push(...kept)
    out.push('')
  }
  const joined = out.join('\n').replace(/\n{3,}/gu, '\n\n')
  const next = joined.endsWith('\n') ? `${stripTrailing(joined, '\n')}\n` : joined
  return { text: next, removed }
}

function main() {
  let files = 0
  let removed = 0
  for (const name of fs.readdirSync(dir).filter((file) => file.endsWith('.kind.toml')).sort()) {
    const file = path.join(dir, name)
    const before = fs.readFileSync(file, 'utf8')
    const result = stripPanelKeys(before)
    if (result.text === before) continue
    files += 1
    removed += result.removed
    console.log(`${dryRun ? 'would edit' : 'edited'} ${name} (${result.removed} keys)`)
    if (!dryRun) fs.writeFileSync(file, result.text)
  }
  console.log(JSON.stringify({ dryRun, files, removed }))
}

if (import.meta.main) main()
