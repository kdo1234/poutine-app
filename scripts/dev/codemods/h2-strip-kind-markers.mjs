#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// H2: removes the generator's markers and anchors from every tracked file.
//   whole-line  `// <kind:NAME:begin>` / `// <kind:NAME:end>` / `# <kind:NAME:begin>` / `# ... :end>`  -> the line is removed
//   whole-line  `// <kind-scaffold:ID>` / `# <kind-scaffold:ID>`                                       -> the line is removed
//   trailing    `code // <kind:NAME>` / `code # <kind:NAME>`                                          -> the comment is removed
// Usage: node scripts/dev/codemods/h2-strip-kind-markers.mjs [--dry-run]
// Prints counts per kind of change and the lines it did not understand (residual); exits 1 when residual lines exist.
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'

const dryRun = process.argv.includes('--dry-run')
const skip = (file) => file === 'scripts/dev/codemods/h2-strip-kind-markers.mjs' || file === 'scripts/dev/markers-pair-check.mjs' || file.includes('.generated.')
  || file.startsWith('docs/archive/') || file.startsWith('docs/audits/') || file.startsWith('node_modules/') || /\.(?:png|jpg|jpeg|gif|pdf|ico|woff2?|sqlite|zip)$/u.test(file)
// The line shapes are matched on the trimmed line (`trim` and `\s` cover the same characters), so no
// whitespace run sits next to another one in a pattern.
const blockMarker = /^(?:\/\/|#)\s*<kind:[a-z]+:(?:begin|end)>$/u
const anchorMarker = /^(?:\/\/|#)\s*<kind-scaffold:[A-Za-z0-9_:-]+>$/u
const trailingMarker = /(?:\/\/|#)\s*<kind:[a-z]+>$/u
const blockLine = { test: (line) => blockMarker.test(line.trim()) }
const anchorLine = { test: (line) => anchorMarker.test(line.trim()) }

/** `line` without a trailing `// <kind:x>` or `# <kind:x>` marker and the whitespace before it, or null. */
function withoutTrailingMarker(line) {
  const trimmed = line.trimEnd()
  const found = trailingMarker.exec(trimmed)
  if (!found || found.index === 0 || !/\s/u.test(trimmed[found.index - 1])) return null
  let start = found.index
  while (start > 0 && /\s/u.test(trimmed[start - 1])) start -= 1
  return trimmed.slice(0, start)
}
const any = /<kind(?:-scaffold)?:/u

const files = splitLines(execFileSync(gitBin, ['grep', '-l', '-E', '<kind(-scaffold)?:'], { encoding: 'utf8' })).filter((file) => file && !skip(file))
const counts = { blockLines: 0, anchorLines: 0, trailing: 0 }
const residual = []
for (const file of files) {
  const out = []
  const crlf = fs.readFileSync(file, 'utf8').includes('\r\n')
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/u)
  lines.forEach((line, index) => {
    if (blockLine.test(line)) { counts.blockLines += 1; return }
    if (anchorLine.test(line)) { counts.anchorLines += 1; return }
    const stripped = withoutTrailingMarker(line)
    if (stripped !== null && !any.test(stripped)) { counts.trailing += 1; out.push(stripped); return }
    if (any.test(line)) residual.push(`${file}:${index + 1}: ${line.trim().slice(0, 120)}`)
    out.push(line)
  })
  if (!dryRun && (out.length !== lines.length || out.some((line, index) => line !== lines[index]))) fs.writeFileSync(file, out.join(crlf ? '\r\n' : '\n'))
}
console.log(JSON.stringify({ dryRun, files: files.length, ...counts }))
for (const line of residual) console.log(`RESIDUAL ${line}`)
process.exit(residual.length > 0 ? 1 : 0)
