#!/usr/bin/env node
/**
 * javascript:S2871 / typescript:S2871: bare `sort()` and `toSorted()` get a compare
 * that keeps the default order (ToString, then UTF-16 code units). Not localeCompare.
 *
 * Dry run by default. Pass --write to apply.
 *
 *   node scripts/dev/codemods/sonar-fix-s2871.mjs --dry-run file.mjs
 *   node scripts/dev/codemods/sonar-fix-s2871.mjs --write file.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'

const COMPARE = '(left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)'
const BARE = /\.(toSorted|sort)\(\s*\)/g

export function addCodePointCompare(source) {
  return source.replace(BARE, (match, name) => `.${name}(${COMPARE})`)
}

function filesFromArgv(argv) {
  return argv.filter((arg) => arg !== '--write' && arg !== '--dry-run')
}

function run(argv = process.argv.slice(2)) {
  const write = argv.includes('--write')
  const paths = filesFromArgv(argv)
  if (paths.length === 0) {
    console.error('usage: node scripts/dev/codemods/sonar-fix-s2871.mjs [--write] <file>...')
    return 2
  }
  let sites = 0
  for (const file of paths) {
    const source = readFileSync(file, 'utf8')
    const next = addCodePointCompare(source)
    const count = [...source.matchAll(BARE)].length
    sites += count
    if (count === 0) continue
    console.log(`${write ? 'write' : 'dry-run'} ${file}: ${count}`)
    if (write && next !== source) writeFileSync(file, next)
  }
  console.log(`bare sorts: ${sites}`)
  return 0
}

if (import.meta.main) process.exit(run())
