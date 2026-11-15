import { splitLines } from '../../lib/splitLines.mjs'
// Adds `with { type: 'json' }` to every static JSON import under src/ and electron/ (Node ESM needs it).
// Usage: node scripts/dev/codemods/json-import-attribute.mjs [--apply]
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const apply = process.argv.includes('--apply')
// Matched on the line without its trailing whitespace; without a `;` that whitespace stays after the attribute.
const bare = /^(\s*(?:import|export)\b[^;\n]*\bfrom\s+['"][^'"]*\.json['"])(\s*;?)$/
let changed = 0
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) { if (name !== 'node_modules') walk(path); continue }
    if (!/\.(ts|tsx)$/.test(name)) continue
    const lines = splitLines(readFileSync(path, 'utf8'))
    let touched = false
    const out = lines.map((line) => {
      const trimmed = line.trimEnd()
      const m = bare.exec(trimmed)
      if (!m) return line
      touched = true
      return `${m[1]} with { type: 'json' }${m[2].includes(';') ? m[2] : line.slice(trimmed.length)}`
    })
    if (touched) { changed += 1; if (apply) writeFileSync(path, out.join('\n')) ; console.log(path) }
  }
}
for (const dir of ['src', 'electron']) walk(dir)
console.log(`${changed} files${apply ? ' changed' : ' would change'}`)
