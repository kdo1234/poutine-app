import { splitLines } from '../../lib/splitLines.mjs'
// L10N-17 codemod: matching and parsing code uses toLowerCase()/toUpperCase() or foldSearch, never
// toLocale*Case (D11). Dry run by default; pass --apply to write. Skips tests and the check script.
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import { readFileSync, writeFileSync } from 'node:fs'

const apply = process.argv.includes('--apply')
const files = splitLines(execFileSync(gitBin, ['grep', '-lE', 'toLocale(Lower|Upper)Case\\(\\)', '--', 'src', 'electron', 'scripts/audit-vault-keyword-leaks.mjs'], { encoding: 'utf8' })
  ).filter((file) => file && !/\.test\.[tj]sx?$/u.test(file))
let count = 0
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const next = text.replace(/toLocaleLowerCase\(\)/gu, 'toLowerCase()').replace(/toLocaleUpperCase\(\)/gu, 'toUpperCase()')
  if (next === text) continue
  count += text.split('toLocale').length - 1
  console.log(`${apply ? 'rewrote' : 'would rewrite'} ${file}`)
  if (apply) writeFileSync(file, next)
}
console.log(`${count} call(s) in ${files.length} file(s)`)
