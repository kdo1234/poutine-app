#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// Item 59, E8: `paperRecordForPanel(id)`, `taskForPanel(id)` become `recordForPanel('paper', id)`, `recordForPanel('task', id)`.
// A dotted receiver is kept. A bare reference that isn't a call is listed for a hand edit.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const write = process.argv.includes('--write')
const files = splitLines(execFileSync('rg', ['-l', '\\b(\\w+RecordForPanel|taskForPanel|noteForPanel)\\b', 'src'], { encoding: 'utf8' }).trim()).filter((file) => !file.startsWith('src/app/kindHooks/') && !file.endsWith('transcriptPanelRecord.ts'))
const call = /(^|[^\w$])((?:[\w$]+\.)*)(?:(\w+)RecordForPanel|(task|note)ForPanel)\(/gmu
const bare = /\b(?:\w+RecordForPanel|taskForPanel|noteForPanel)\b(?!\()/gu
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  const next = source.replace(call, (match, lead, receiver, kind, shortKind, offset) => {
    if (source.slice(Math.max(0, offset - 9), offset + lead.length).endsWith('function ')) return match
    return `${lead}${receiver}recordForPanel('${kind ?? shortKind}', `
  })
  const left = next.match(bare) ?? []
  console.log(`${file}: ${next === source ? 'no calls' : 'calls rewritten'}; bare left: ${left.length}`)
  if (write && next !== source) writeFileSync(file, next)
}
