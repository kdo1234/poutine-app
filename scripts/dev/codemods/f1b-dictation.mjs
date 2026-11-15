#!/usr/bin/env node
// One-off codemod (F1b-1): fields that draw no mic today get `dictation = false` after their `key = "<x>"` line.
// Usage: node scripts/dev/codemods/f1b-dictation.mjs [--dry-run]
import { readFileSync, writeFileSync } from 'node:fs'

export const noMic = {
  report: ['title'], study: ['slug'], card: ['front', 'back', 'sourceAnchor'],
  team: ['name', 'description'], source: ['name', 'uri', 'canonicalUri'], person: ['firstName', 'lastName'],
  routine: ['name', 'prompt'], project: ['name', 'description'],
  learnday: ['date', 'device'], learnpack: ['packId', 'version'],
}

if (import.meta.main) {
  const dryRun = process.argv.includes('--dry-run')
  let changed = 0
  for (const [kind, keys] of Object.entries(noMic)) {
    const file = `kinds/${kind}.kind.toml`
    let text = readFileSync(file, 'utf8')
    for (const key of keys) {
      const line = new RegExp(`^key = "${key}"\\n`, 'mu')
      const at = text.search(line)
      if (at < 0) { console.log(`gone: ${kind}.${key}`); continue }
      const end = at + text.slice(at).indexOf('\n') + 1
      const rest = text.slice(end)
      const nextTable = rest.search(/^\[/mu)
      const block = nextTable < 0 ? rest : rest.slice(0, nextTable)
      if (/^dictation = /mu.test(block)) { console.log(`already: ${kind}.${key}`); continue }
      text = text.slice(0, end) + 'dictation = false\n' + text.slice(end)
      changed += 1
    }
    if (!dryRun) writeFileSync(file, text)
  }
  console.log(`${dryRun ? 'would add' : 'added'} ${changed}`)
}
