#!/usr/bin/env node
/**
 * Item 84: one ellipsis on loading copy. "Loading..." (and "Loading history...") becomes "Loading…".
 * Dry run by default; pass --write to apply under src/ and in docs/technical-guide.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
const loadingDots = /Loading((?:[^\\\n'"`]{0,80})?)\.\.\./gu

export function loadingEllipsis(source) {
  return source.replace(loadingDots, 'Loading$1…')
}

function filesUnder(dir, acc) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
    const full = path.join(dir, name)
    const stat = fs.statSync(full)
    if (stat.isDirectory()) filesUnder(full, acc)
    else if (/\.(ts|tsx|mjs|md|css)$/u.test(name)) acc.push(full)
  }
  return acc
}

function main() {
  const files = [
    ...filesUnder(path.join(repoRoot, 'src'), []),
    path.join(repoRoot, 'docs', 'technical-guide.md'),
  ]
  let changed = 0
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8')
    const next = loadingEllipsis(source)
    if (next === source) continue
    changed += 1
    const rel = path.relative(repoRoot, file)
    console.log(`${write ? 'wrote' : 'would write'} ${rel}`)
    if (write) fs.writeFileSync(file, next)
  }
  console.log(`${changed} file${changed === 1 ? '' : 's'}`)
}

if (import.meta.main) main()
