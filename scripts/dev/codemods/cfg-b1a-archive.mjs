#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// CFG-B1a step 2: deletes the [archive] table from every kind descriptor, and replaces each
// kindArchivedDefault('<kind>') call under src/ with false (removing the unused import). `--dry` prints only.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const dry = process.argv.includes('--dry')
const skip = new Set(['src/domain/archiveMutation.ts', 'src/domain/kindBlankCreate.test.ts'])
let tomls = 0
for (const dir of ['kinds', 'kinds/examples']) {
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.kind.toml'))) {
    const file = path.join(dir, name)
    const lines = splitLines(fs.readFileSync(file, 'utf8'))
    const start = lines.findIndex((l) => l.trim() === '[archive]')
    if (start < 0) continue
    let end = start + 1
    while (end < lines.length && !/^\[/.test(lines[end]) && !/^#/.test(lines[end])) end++
    // drop a comment block directly above [archive]
    let from = start
    while (from > 0 && /^#/.test(lines[from - 1])) from--
    lines.splice(from, end - from)
    tomls++
    if (!dry) fs.writeFileSync(file, lines.join('\n'))
  }
}
const files = splitLines(execFileSync('rg', ['-l', 'kindArchivedDefault', 'src'], { encoding: 'utf8' })).filter(Boolean).filter((f) => !skip.has(f))
let calls = 0
for (const file of files) {
  let text = fs.readFileSync(file, 'utf8')
  text = text.replace(/kindArchivedDefault\([^)]*\)/g, () => { calls++; return 'false' })
  text = text.replace(/^import \{ kindArchivedDefault \} from '[^']*archiveMutation'\n/m, '')
  if (/kindArchivedDefault/.test(text)) console.log(`${file}: import left, fix by hand`)
  if (!dry) fs.writeFileSync(file, text)
}
console.log(`${tomls} TOML files, ${files.length} src files, ${calls} calls${dry ? ' (dry)' : ''}`)
