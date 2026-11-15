#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// CFG-B1a step 1: drops tableName, sortOptions and previewPills from the kind descriptors (text edit).
// previewPills entries become [[preview]] tables after the [list] section. `--dry` prints per file.
import fs from 'node:fs'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'

const dry = process.argv.includes('--dry')
const dirs = ['kinds', 'kinds/examples']
let changedFiles = 0
for (const dir of dirs) {
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.kind.toml'))) {
    const file = path.join(dir, name)
    const text = fs.readFileSync(file, 'utf8')
    const raw = parseToml(text)
    const lines = splitLines(text)
    const out = []
    let pills = null
    const removed = []
    for (const line of lines) {
      if (/^tableName\s*=/.test(line) || /^sortOptions\s*=\s*true\s*$/.test(line)) { removed.push(line.trim()); continue }
      if (/^previewPills\s*=/.test(line)) { removed.push(line.trim()); pills = raw.list?.previewPills ?? []; continue }
      out.push(line)
    }
    if (!removed.length) continue
    if (pills && pills.length) {
      const tables = pills.map((pill) => {
        let when
        if (pill === 'pinned') when = 'record.pinned == true'
        else {
          const field = raw.fields.find((f) => f.key === pill)
          if (!field) throw new Error(`${file}: pill ${pill} is not a field`)
          when = field.type === 'boolean' ? `record.${pill} == true` : field.type === 'number' ? `record.${pill} != 0` : `record.${pill} != ''`
        }
        return ['[[preview]]', `id = "${pill}"`, `when = "${when}"`, '']
      }).flat()
      const listAt = out.findIndex((l) => l.trim() === '[list]')
      let at = out.findIndex((l, i) => i > listAt && /^\[/.test(l))
      if (at < 0) at = out.length
      // keep comments that lead into the next header attached to it
      while (at > listAt + 1 && /^#/.test(out[at - 1])) at--
      out.splice(at, 0, ...tables)
    }
    console.log(`${file}: ${removed.join(' | ')}${pills?.length ? ` -> ${pills.length} [[preview]]` : ''}`)
    changedFiles++
    if (!dry) fs.writeFileSync(file, out.join('\n'))
  }
}
console.log(`${changedFiles} files${dry ? ' (dry)' : ''}`)
