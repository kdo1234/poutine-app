#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 69 CW10: delete confirms must not say undo lasts only until quit.
 * Disk undo (DU1) keeps recent deletes after quit. Dry run by default; --write applies.
 * One literal swap.
 */
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
const from = 'You can restore it with Object ▸ Undo Deleted Object until you quit Poutine.'
const to = 'You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.'
let listed = ''
try {
  listed = execFileSync(gitBin, ['grep', '-l', '-F', '-e', from], { cwd: repoRoot, encoding: 'utf8' })
} catch (error) {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
  if (status !== 1) throw error
}
const files = splitLines(listed).filter(Boolean)
let total = 0
for (const file of files) {
  const full = path.join(repoRoot, file)
  const before = fs.readFileSync(full, 'utf8')
  const count = before.split(from).length - 1
  total += count
  console.log(`${file}: ${count}`)
  if (write && count > 0) fs.writeFileSync(full, before.replaceAll(from, to))
}
if (total === 0) {
  console.error('no matches')
  process.exit(1)
}
console.log(`total: ${total}`)
