// Moves a render-time ref write into an insertion effect:
//   const X = useRef(V)        const X = useRef(V)
//   X.current = V        =>    useInsertionEffect(() => { X.current = V })
// and adds useInsertionEffect to the file's `react` import. Usage: node <this> [--write] <file>...
import fs from 'node:fs'
import { splitLines } from '../../lib/splitLines.mjs'
const args = process.argv.slice(2)
const write = args.includes('--write')
for (const file of args.filter((a) => !a.startsWith('--'))) {
  const lines = splitLines(fs.readFileSync(file, 'utf8'))
  let changed = 0
  for (let i = 0; i < lines.length - 1; i++) {
    const m = /^(\s*)const (\w+) = useRef(?:<[^>]*>)?\((.+)\)$/.exec(lines[i])
    if (!m) continue
    const n = new RegExp(`^\\s*${m[2]}\\.current = (.+)$`).exec(lines[i + 1])
    if (!n || n[1] !== m[3]) continue
    lines[i + 1] = `${m[1]}useInsertionEffect(() => { ${m[2]}.current = ${m[3]} })`
    changed++
  }
  if (!changed) continue
  const k = lines.findIndex((l) => /^import \{[^}]*\} from 'react'$/.test(l))
  if (k < 0) { process.stdout.write(`${file}: NO react import\n`); continue }
  if (!/useInsertionEffect/.test(lines[k])) lines[k] = lines[k].replace(/\{ /, '{ useInsertionEffect, ')
  process.stdout.write(`${file}: ${changed}\n`)
  if (write) fs.writeFileSync(file, lines.join('\n'))
}
