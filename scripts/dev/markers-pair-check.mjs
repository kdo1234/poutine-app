#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// Pairs every `<kind:NAME:begin>` with its `<kind:NAME:end>` per file and prints the ones that do not pair.
import { execFileSync } from 'node:child_process'
import { gitBin } from '../lib/gitBin.mjs'
import fs from 'node:fs'

const files = splitLines(execFileSync(gitBin, ['grep', '-l', '-E', '<kind:[a-z]+:(begin|end)>'], { encoding: 'utf8' })).filter(Boolean)
let problems = 0
for (const file of files) {
  const stack = []
  splitLines(fs.readFileSync(file, 'utf8')).forEach((line, index) => {
    for (const match of line.matchAll(/<kind:([a-z]+):(begin|end)>/gu)) {
      const [, name, edge] = match
      if (edge === 'begin') { stack.push({ name, line: index + 1 }); continue }
      const at = stack.findLastIndex((open) => open.name === name)
      if (at < 0) { console.log(`END without begin: ${file}:${index + 1} ${name}`); problems += 1 } else stack.splice(at, 1)
    }
  })
  for (const open of stack) { console.log(`BEGIN without end: ${file}:${open.line} ${open.name}`); problems += 1 }
}
console.log(`unpaired: ${problems}`)
