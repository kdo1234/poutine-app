#!/usr/bin/env node
// Plan 59, stage D. Adapts the files taken from 59-research/spikes/p3b-save-hard-kinds.patch to the code after B1b:
// drafts use their field's key, so `draftKey` and the tests' alias maps go. Run once per run on the files it took.
// Usage: node scripts/dev/codemods/d1-adapt-proof.mjs [--dry-run] <file>...
import { readFileSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const dryRun = args[0] === '--dry-run'
for (const file of dryRun ? args.slice(1) : args) {
  const before = readFileSync(file, 'utf8')
  const after = before
    .replace(/, draftKey: '[A-Za-z]+'/g, '')
    .replace(/field\.draftKey \?\? field\.key/g, 'field.key')
    .replace(/ {2}\/\*\* The draft's key when it differs[^\n]*\n {2}draftKey\?: string\n/, '')
    .replace(/draftKey: _draftKey, /g, '')
    .replace(/\.map\(\(\{ _?draftKey[^)]*\) => field\)/g, '')
    .replace(/^const (\w*[aA]lias) = \{[^}]*\}$/gm, 'const $1: Record<string, string> = {}')
    .replace(/drafts: \{ project: /g, 'drafts: { projectId: ')
    .replace(/, project: 'project_/g, ", projectId: 'project_")
  console.log(`${before === after ? 'same   ' : 'changed'} ${file}`)
  if (!dryRun && before !== after) writeFileSync(file, after)
}
