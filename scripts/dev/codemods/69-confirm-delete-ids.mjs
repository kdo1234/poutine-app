#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 69: delete confirms take the object ids so the dialog can name inbound links.
 * Dry run by default; pass --write to apply. One literal type swap.
 */
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
const from = 'confirmDelete: (label: string) => Promise<boolean>'
const to = 'confirmDelete: (label: string, ids?: readonly string[]) => Promise<boolean>'
const files = splitLines(execFileSync(gitBin, ['grep', '-l', '-F', '-e', from, '--', 'src'], { cwd: repoRoot, encoding: 'utf8' })
  )
  .filter(Boolean)
for (const file of files) {
  const full = path.join(repoRoot, file)
  const before = fs.readFileSync(full, 'utf8')
  const count = before.split(from).length - 1
  console.log(`${file}: ${count}`)
  if (write && count > 0) fs.writeFileSync(full, before.replaceAll(from, to))
}
