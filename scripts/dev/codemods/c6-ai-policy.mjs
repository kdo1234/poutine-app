#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// C6: adds `aiWritable = false` / `aiVisible = ...` lines to the kind files, and the kind-level chat/sandbox lines.
// Usage: node scripts/dev/codemods/c6-ai-policy.mjs [--dry-run]. Idempotent.
import { readFileSync, writeFileSync } from 'node:fs'
import { stripTrailing } from '../../lib/textTails.mjs'

const dryRun = process.argv.includes('--dry-run')
const words = (s) => s.trim().split(/\s+/)

const notWritable = {
  task: 'sequence recurrenceSourceId recurrenceSuccessorDate statusBeforeCheck sourceChatId sourceChatMessageId sourcePaperRowId',
  note: 'sequence mergedIds sourceChatId sourceChatMessageId sourcePaperRowId',
  project: 'system',
  person: 'mergedIds external',
  attachment: 'fileName mimeType byteSize chatId',
  source: 'canonicalUri contentHash originalFileName mimeType pageCount readableExtractor readableExtractedAt readableHtmlPath readableMarkdownPath readableText screenshotHash screenshotPath screenshotThumbPath assetPath',
  card: 'easeFactor intervalDays repetitions lastReviewedAt lapses scheduler fsrsStability fsrsDifficulty fsrsState fsrsLastReview reviewLog dueDate suspended buriedUntil lastWrongAnswer lastWrongAt',
  transcript: 'speechSegments',
  paper: 'taskId participants rows',
}
const notVisible = {
  task: 'sourceChatId recurrenceSuccessorDate statusBeforeCheck',
  note: 'mergedIds',
  project: 'system',
  person: 'primaryEmail mergedIds external',
  paper: 'rows',
  attachment: 'chatId',
  source: 'contentHash readableExtractor readableExtractedAt readableHtmlPath readableMarkdownPath screenshotHash screenshotPath screenshotThumbPath assetPath',
  card: 'easeFactor intervalDays repetitions lastReviewedAt lapses scheduler fsrsStability fsrsDifficulty fsrsState fsrsLastReview reviewLog lastWrongAnswer lastWrongAt',
  report: 'reads',
  routine: 'enabledAt runsOnDeviceId reads runRequestedAt',
  study: 'listenedAt listenedUnit listenedSentence',
  transcript: 'speechSegments taskSuggestions',
}
const visible = { person: 'emails phones organization jobTitle' }
const chatReadOnly = ['routine', 'report', 'study', 'learnday', 'learnpack']

const plan = {}
const want = (kind, field, line) => { ((plan[kind] ??= {})[field] ??= []).push(line) }
for (const [kind, list] of Object.entries(notWritable)) for (const f of words(list)) want(kind, f, 'aiWritable = false')
for (const [kind, list] of Object.entries(notVisible)) for (const f of words(list)) want(kind, f, 'aiVisible = false')
for (const [kind, list] of Object.entries(visible)) for (const f of words(list)) want(kind, f, 'aiVisible = true')

const kinds = new Set([...Object.keys(plan), ...chatReadOnly, 'attachment'])
for (const kind of kinds) {
  const path = `kinds/${kind}.kind.toml`
  let lines = splitLines(readFileSync(path, 'utf8'))
  const original = lines.join('\n')
  // Field blocks: start at `[[fields]]`, end before the next line starting with `[`.
  for (const [field, adds] of Object.entries(plan[kind] ?? {})) {
    const keyAt = lines.findIndex((l) => l === `key = "${field}"`)
    if (keyAt < 0) { console.log(`skip ${kind}.${field}`); continue }
    let end = keyAt + 1
    while (end < lines.length && !lines[end].startsWith('[')) end++
    const block = lines.slice(keyAt, end)
    const insert = adds.filter((a) => !block.some((l) => l.startsWith(a.split(' = ')[0] + ' =')))
    for (const a of insert) console.log(`add ${kind}.${field}: ${a}`)
    lines.splice(keyAt + 1, 0, ...insert)
  }
  let text = lines.join('\n')
  if (chatReadOnly.includes(kind) && !/^\[chat\]/m.test(text)) {
    console.log(`add ${kind}: [chat] writable = false`)
    text = stripTrailing(text, '\n') + ('\n\n[chat]\nwritable = false\n')
  }
  if (kind === 'report') {
    const next = text.replace(/\[sandbox\]\nwritable = true\n\n?/, '')
    if (next !== text) console.log('remove report: [sandbox]')
    text = next
  }
  if (kind === 'attachment' && !/^\[sandbox\]/m.test(text)) {
    console.log('add attachment: [sandbox] deletable = true')
    text = stripTrailing(text, '\n') + ('\n\n[sandbox]\ndeletable = true\n')
  }
  if (text !== original && !dryRun) writeFileSync(path, text)
}
