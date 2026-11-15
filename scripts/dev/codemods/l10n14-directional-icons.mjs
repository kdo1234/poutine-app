// L10N-14 codemod (D8): a lucide icon that points a direction (chevrons, arrows, undo/redo, panel
// toggles, skip) gets a `data-directional` attribute, which `:dir(rtl) [data-directional]` mirrors.
// Dry run by default; --apply writes. Usage: node l10n14-directional-icons.mjs [--apply] <tsx files...>
import { readFileSync, writeFileSync } from 'node:fs'
import { untaggedDirectionalIcons } from '../../lib/directionalIcons.mjs'

const apply = process.argv.includes('--apply')
let total = 0
for (const file of process.argv.slice(2).filter((arg) => !arg.startsWith('--'))) {
  const text = readFileSync(file, 'utf8')
  const edits = untaggedDirectionalIcons(file, text)
  if (!edits.length) continue
  let next = text
  for (const at of edits.sort((a, b) => b - a)) next = `${next.slice(0, at)} data-directional${next.slice(at)}`
  total += edits.length
  console.log(`${apply ? 'rewrote' : 'would rewrite'} ${file}: ${edits.length}`)
  if (apply) writeFileSync(file, next)
}
console.log(`${total} icon(s)`)
