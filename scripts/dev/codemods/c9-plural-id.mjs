#!/usr/bin/env node
// C9-2: pluralId is required. Adds `pluralId = "<kind>s"` after the `kind = ...` line of each kinds/**/*.kind.toml
// that lacks it. `--dry-run` prints the files without writing.
import fs from 'node:fs'
import path from 'node:path'
const dry = process.argv.includes('--dry-run')
const roots = ['kinds', 'kinds/examples']
let changed = 0
for (const root of roots) {
  for (const name of fs.readdirSync(root).filter((n) => n.endsWith('.kind.toml'))) {
    const file = path.join(root, name)
    const text = fs.readFileSync(file, 'utf8')
    if (/^pluralId\s*=/mu.test(text)) continue
    const match = text.match(/^kind\s*=\s*"([^"]+)"[^\n]*\n/mu)
    if (!match) { console.log(`${file}: no kind line`); continue }
    const next = text.replace(match[0], `${match[0]}pluralId = "${match[1]}s"\n`)
    console.log(`${file}: pluralId = "${match[1]}s"`)
    changed += 1
    if (!dry) fs.writeFileSync(file, next)
  }
}
console.log(`${changed} file(s)${dry ? ' (dry run)' : ''}`)
