// Turns a one-line method signature in a type into a property signature with an arrow type, so
// reading it off an object is not an unbound method (@typescript-eslint/unbound-method).
// Usage: node scripts/dev/codemods/method-to-property-signature.mjs [--write] <file> <name>...
import fs from 'node:fs'
import { splitLines } from '../../lib/splitLines.mjs'

const args = process.argv.slice(2)
const write = args[0] === '--write'
const [file, ...names] = write ? args.slice(1) : args
const text = fs.readFileSync(file, 'utf8')
const out = []
let changed = 0
for (const line of splitLines(text)) {
  let next = line
  for (const name of names) {
    const match = new RegExp(`^(\\s*)(readonly )?${name}(\\??)\\((.*)\\)\\s*:\\s*(.+?)(;?)$`, 'u').exec(line)
    if (match && !line.trimEnd().endsWith('{')) {
      next = `${match[1]}${match[2] ?? ''}${name}${match[3]}: (${match[4]}) => ${match[5]}${match[6]}`
      changed += 1
    }
  }
  out.push(next)
}
process.stdout.write(`${file}: ${changed} signature(s)\n`)
if (write && changed) fs.writeFileSync(file, out.join('\n'))
