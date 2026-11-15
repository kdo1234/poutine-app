#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// F1a-1: implicit fields (ones the panel never drew) become `panelHidden = true` in the kind TOML.
// Adds `panelHidden = true` directly after the field's `key = "<x>"` line unless the entry has it, and
// `aiVisible = true` after that unless the entry already has an `aiVisible` line (AI visibility doesn't
// move in stage F). Usage: node scripts/dev/codemods/f1a-panel-hidden.mjs [--dry-run]
import fs from 'node:fs'
import path from 'node:path'

const hidden = {
  report: ['routineId'],
  attachment: ['projectId', 'taskId', 'people'],
  project: ['system'],
  task: ['sequence', 'sourceId', 'sourcePaperId', 'recurrenceSourceId', 'sourceChatMessageId', 'sourcePaperRowId'],
  note: ['sequence', 'sourceId', 'sourcePaperId', 'sourceChatMessageId', 'sourcePaperRowId'],
}

/** The entry's lines start at a `[[fields]]` line and end before the next `[` table line. */
export function addPanelHidden(text, keys) {
  const lines = splitLines(text)
  const out = []
  const added = []
  const found = new Set()
  let index = 0
  while (index < lines.length) {
    if (lines[index].trim() !== '[[fields]]') { out.push(lines[index++]); continue }
    let end = index + 1
    while (end < lines.length && !lines[end].startsWith('[')) end += 1
    const entry = lines.slice(index, end)
    const keyAt = entry.findIndex((line) => /^key\s*=/u.test(line))
    const key = keyAt < 0 ? '' : /^key\s*=\s*"([^"]+)"/u.exec(entry[keyAt])?.[1] ?? ''
    if (keys.includes(key)) {
      found.add(key)
      const extra = []
      if (!entry.some((line) => /^panelHidden\s*=/u.test(line))) extra.push('panelHidden = true')
      if (!entry.some((line) => /^aiVisible\s*=/u.test(line))) extra.push('aiVisible = true')
      if (extra.length) { entry.splice(keyAt + 1, 0, ...extra); added.push(key) }
    }
    out.push(...entry)
    index = end
  }
  return { text: out.join('\n'), added, gone: keys.filter((key) => !found.has(key)) }
}

if (import.meta.main) {
  const dryRun = process.argv.includes('--dry-run')
  const dir = path.join(import.meta.dirname, '..', '..', '..', 'kinds')
  let total = 0
  for (const [kind, keys] of Object.entries(hidden)) {
    const file = path.join(dir, `${kind}.kind.toml`)
    const result = addPanelHidden(fs.readFileSync(file, 'utf8'), keys)
    for (const key of result.added) { console.log(`${dryRun ? 'would add' : 'added'}: ${kind}.${key}`); total += 1 }
    for (const key of result.gone) console.log(`gone: ${kind}.${key}`)
    if (!dryRun && result.added.length) fs.writeFileSync(file, result.text)
  }
  console.log(`${total} additions`)
}
