#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// OSS-PREP-2: drops the owner's initial where it sits before a ruling date in comments, docs and tests; the date and
// the reason in each sentence stay. The few other attributions were reworded by hand.
//
//   node scripts/dev/codemods/oss-prep-2-owner-initial.mjs          # dry run: counts and 3 sample hunks
//   node scripts/dev/codemods/oss-prep-2-owner-initial.mjs --write
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const write = process.argv.includes('--write')
const excluded = JSON.parse(readFileSync(join(repo, 'config/public-export.json'), 'utf8')).excludes
const skip = /^(package-lock\.json|swift\/PoutineIndexCore\/Sources\/CSQLite\/|swift\/PoutineGitCore\/Sources\/Clibgit2\/deps\/|scripts\/dev\/codemods\/oss-prep-2)/u
const rules = [
  [/\bK,? (?=\(?20\d\d-\d\d-\d\d)/gu, ''],
]
const files = execFileSync(gitBin, ['ls-files', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter((f) => f && !skip.test(f) && !excluded.some((x) => f === x || f.startsWith(`${x}/`)))
let changed = 0, hunks = 0
for (const file of files) {
  if (!existsSync(join(repo, file))) continue
  const text = readFileSync(join(repo, file), 'utf8')
  if (text.includes('\0')) continue
  let next = text
  for (const [from, to] of rules) next = next.replace(from, to)
  if (next === text) continue
  changed += 1
  const before = splitLines(text), after = splitLines(next)
  for (let i = 0; i < before.length; i += 1) {
    if (before[i] === after[i]) continue
    hunks += 1
    if (!write && hunks <= 3) console.log(`${file}:${i + 1}\n- ${before[i].slice(0, 150)}\n+ ${after[i].slice(0, 150)}`)
  }
  if (write) writeFileSync(join(repo, file), next)
}
console.log(`${write ? 'wrote' : 'would change'} ${hunks} lines in ${changed} files`)
