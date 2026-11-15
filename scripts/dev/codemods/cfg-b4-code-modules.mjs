#!/usr/bin/env node
// CFG-B4: `[handWritten] modules = [...]` moves to `[code] modules = [...]` in kinds/*.kind.toml.
// A kind with a hook module also gets `[code] app = "src/app/kindHooks/<kind>.app.ts"`.
// Usage: node scripts/dev/codemods/cfg-b4-code-modules.mjs [--dry]
import fs from 'node:fs'
import path from 'node:path'

const dry = process.argv.includes('--dry')
const dir = path.resolve(import.meta.dirname, '../../../kinds')
const HOOK_KINDS = new Set(['task', 'note', 'person'])
const block = /((?:^#.*\n)*)^modules = \[\n(?:  .*\n)*?\]\n/mu
let changed = 0
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.kind.toml')).sort()) {
  const full = path.join(dir, file)
  const text = fs.readFileSync(full, 'utf8')
  const kind = file.replace('.kind.toml', '')
  const wantsApp = HOOK_KINDS.has(kind)
  const match = block.exec(text)
  if (!match && !wantsApp) continue
  if (/^\[code\]/mu.test(text)) throw new Error(`${file}: already has [code]`)
  const lines = []
  if (wantsApp) lines.push(`app = "src/app/kindHooks/${kind}.app.ts"`)
  let next = text
  if (match) {
    const after = text.slice(match.index + match[0].length).split(/\r?\n/u).find((l) => l.trim() !== '')
    if (after !== undefined && !after.startsWith('[')) throw new Error(`${file}: modules is not the last key of its table`)
    lines.push(match[0].trimEnd())
    next = text.slice(0, match.index) + text.slice(match.index + match[0].length)
  }
  const tail = next.endsWith('\n') ? '' : '\n'
  // [code] goes where the modules block stood, so the tables after it are unchanged.
  const insertAt = match ? match.index : next.length
  next = `${next.slice(0, insertAt)}${match ? '' : tail}\n[code]\n${lines.join('\n')}\n${next.slice(insertAt)}`
  changed += 1
  console.log(`${dry ? 'would change' : 'changed'} ${file}`)
  if (!dry) fs.writeFileSync(full, next)
}
console.log(`${changed} files`)
