// SCAN-FIX row 23: `String(x)` of a value typed as an object (a fetch input or body) in test files becomes
// `scalarText(x)`. Input: lines of `file:line:col rule message` on stdin (the typed lint hits). --dry-run prints only.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { splitLines } from '../../lib/splitLines.mjs'

const dry = process.argv.includes('--dry-run')
const hits = splitLines(readFileSync(0, 'utf8')).filter((l) => / no-base-to-string /.test(l))
const byFile = new Map()
for (const l of hits) {
  const [file, line, col] = l.split(' ')[0].split(':')
  if (!byFile.has(file)) byFile.set(file, [])
  byFile.get(file).push({ line: Number(line), col: Number(col) })
}
const target = resolve('src/domain/scalarText')
for (const [file, sites] of byFile) {
  const lines = splitLines(readFileSync(file, 'utf8'))
  let changed = 0
  for (const { line, col } of sites) {
    const text = lines[line - 1]
    const at = text.lastIndexOf('String(', col - 1)
    if (at < 0 || col - 1 - at > 12) { process.stdout.write(`skip ${file}:${line} (manual)\n`); continue }
    lines[line - 1] = `${text.slice(0, at)}scalarText(${text.slice(at + 7)}`
    changed += 1
  }
  if (!changed) continue
  let source = lines.join('\n')
  if (!/import \{[^}]*\bscalarText\b[^}]*\} from/.test(source)) {
    let rel = relative(dirname(resolve(file)), target)
    if (!rel.startsWith('.')) rel = `./${rel}`
    const imports = [...source.matchAll(/^import .*$/gm)]
    const last = imports.at(-1)
    const lastEnd = last ? last.index + last[0].length : 0
    source = `${source.slice(0, lastEnd)}${lastEnd ? '\n' : ''}import { scalarText } from '${rel}'${lastEnd ? '' : '\n'}${source.slice(lastEnd)}`
  }
  process.stdout.write(`${dry ? 'would edit' : 'edit'} ${file}: ${changed}\n`)
  if (!dry) writeFileSync(file, source)
}
