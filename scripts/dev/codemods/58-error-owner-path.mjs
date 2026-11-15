/**
 * Point imports of the CW4 error owner at src/domain/errorText/errorCore.ts.
 * Run once from the repo root: node scripts/dev/codemods/58-error-owner-path.mjs
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const skip = new Set(['node_modules', '.git', 'dist', 'out', 'coverage', 'ios', 'public'])

function filesUnder(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) filesUnder(path, out)
    else if (/\.(?:ts|tsx|mjs|md)$/u.test(name)) out.push(path)
  }
  return out
}

let changed = 0
for (const path of filesUnder('.')) {
  if (path.includes('scripts/dev/codemods/58-error-owner-path.mjs')) continue
  const before = readFileSync(path, 'utf8')
  const after = before
    .replaceAll(/domain\/userFacingError(?![\w])/gu, 'domain/errorText/errorCore')
    .replaceAll("from './userFacingError'", "from './errorText/errorCore'")
  if (after === before) continue
  writeFileSync(path, after)
  changed += 1
  console.log(path)
}
console.log(`updated ${changed} files`)
