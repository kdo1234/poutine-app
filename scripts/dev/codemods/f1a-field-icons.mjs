#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// F1a-1: field icons are data. Adds `icon = "<name>"` after the `key = "<x>"` line of every field in every
// kinds/*.kind.toml whose key is in the table (SchemaFieldIcons used to branch on those names).
// Usage: node scripts/dev/codemods/f1a-field-icons.mjs [--dry-run]
import fs from 'node:fs'
import path from 'node:path'

const iconByKey = { firstName: 'letterF', lastName: 'letterL', name: 'title', title: 'title', status: 'status', favorite: 'favorite', urgent: 'urgent', dueDate: 'due', completedAt: 'completed', parentTaskId: 'letterP' }

export function addFieldIcons(text) {
  const lines = splitLines(text)
  const out = []
  const added = []
  let index = 0
  while (index < lines.length) {
    if (lines[index].trim() !== '[[fields]]') { out.push(lines[index++]); continue }
    let end = index + 1
    while (end < lines.length && !lines[end].startsWith('[')) end += 1
    const entry = lines.slice(index, end)
    const keyAt = entry.findIndex((line) => /^key\s*=/u.test(line))
    const key = keyAt < 0 ? '' : /^key\s*=\s*"([^"]+)"/u.exec(entry[keyAt])?.[1] ?? ''
    if (Object.hasOwn(iconByKey, key) && !entry.some((line) => /^icon\s*=/u.test(line))) {
      entry.splice(keyAt + 1, 0, `icon = "${iconByKey[key]}"`)
      added.push(key)
    }
    out.push(...entry)
    index = end
  }
  return { text: out.join('\n'), added }
}

if (import.meta.main) {
  const dryRun = process.argv.includes('--dry-run')
  const dir = path.join(import.meta.dirname, '..', '..', '..', 'kinds')
  let total = 0
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.kind.toml')).sort()) {
    const result = addFieldIcons(fs.readFileSync(path.join(dir, file), 'utf8'))
    for (const key of result.added) console.log(`${dryRun ? 'would add' : 'added'}: ${file}.${key}`)
    total += result.added.length
    if (!dryRun && result.added.length) fs.writeFileSync(path.join(dir, file), result.text)
  }
  console.log(`${total} icons`)
}
