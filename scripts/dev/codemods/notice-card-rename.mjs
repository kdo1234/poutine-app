#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * S29c: the error-tray card also shows info notices, so `ErrorNotice` (component, props type, file) is `NoticeCard`.
 * Whole-word only (RuntimeErrorNotice and friends stay). Dry run by default; pass --write to apply.
 * Never touches config/*-baseline.json (the merge agent re-measures those).
 */
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
const word = /\bErrorNotice(?=Props\b|\b)/gu
const files = splitLines(execFileSync(gitBin, ['grep', '-lw', '-e', 'ErrorNotice', '-e', 'ErrorNoticeProps', '--', 'src', 'docs', 'electron', 'scripts'], { cwd: repoRoot, encoding: 'utf8' })
  ).filter((file) => file && !file.startsWith('scripts/dev/codemods/notice-card-rename'))
for (const file of files) {
  const full = path.join(repoRoot, file)
  const before = fs.readFileSync(full, 'utf8')
  const after = before.replace(word, 'NoticeCard')
  console.log(`${file}: ${(before.match(word) ?? []).length}`)
  if (write) fs.writeFileSync(full, after)
}
for (const base of ['ErrorNotice.tsx', 'ErrorNotice.test.tsx']) {
  const from = path.join(repoRoot, 'src/components', base)
  console.log(`rename ${base}`)
  if (write) execFileSync(gitBin, ['mv', from, path.join(repoRoot, 'src/components', base.replace('ErrorNotice', 'NoticeCard'))], { cwd: repoRoot })
}
