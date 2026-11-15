// L10N-14 codemod (D8): physical left/right CSS properties become logical ones so a right-to-left
// document mirrors: margin/padding/border-left|right, left|right, text-align: left|right.
// Dry run by default; --apply writes. Usage: node l10n14-logical-css.mjs [--apply] <css files...>
import { readFileSync, writeFileSync } from 'node:fs'

const apply = process.argv.includes('--apply')
const side = { left: 'start', right: 'end' }
let total = 0
for (const file of process.argv.slice(2).filter((arg) => !arg.startsWith('--'))) {
  const text = readFileSync(file, 'utf8')
  let count = 0
  const next = text
    .replace(/(^|[\s;{])(margin|padding|border|scroll-margin|scroll-padding)-(left|right)(-[a-z]+)?(\s*:)/gu, (_m, lead, base, dir, rest = '', colon) => {
      count += 1
      return `${lead}${base}-inline-${side[dir]}${rest}${colon}`
    })
    .replace(/(^|[\s;{])(left|right)(\s*:)/gu, (_m, lead, dir, colon) => {
      count += 1
      return `${lead}inset-inline-${side[dir]}${colon}`
    })
    .replace(/(^|[\s;{])(text-align\s*:\s*)(left|right)\b/gu, (_m, lead, prop, dir) => {
      count += 1
      return `${lead}${prop}${side[dir]}`
    })
  if (!count) continue
  total += count
  console.log(`${apply ? 'rewrote' : 'would rewrite'} ${file}: ${count}`)
  if (apply) writeFileSync(file, next)
}
console.log(`${total} declaration(s)`)
