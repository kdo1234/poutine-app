#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// F9: removes the `formControls="all"` line from src/components/*ObjectPanel.tsx (the renderer no longer has the prop).
//   node scripts/dev/codemods/f9-form-controls.mjs [--dry-run]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const dir = 'src/components'
const dry = process.argv.includes('--dry-run')
let count = 0
for (const name of readdirSync(dir).filter((file) => /ObjectPanel\.tsx$/u.test(file))) {
  const file = path.join(dir, name)
  const lines = splitLines(readFileSync(file, 'utf8'))
  const kept = lines.filter((line) => line.trim() !== 'formControls="all"')
  const removed = lines.length - kept.length
  if (removed === 0) continue
  count += removed
  console.log(`${file}: ${removed}`)
  if (!dry) writeFileSync(file, kept.join('\n'))
}
console.log(`removed ${count} line(s)${dry ? ' (dry run)' : ''}`)
