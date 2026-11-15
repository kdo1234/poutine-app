#!/usr/bin/env node
// Item 80a (S1): every shortcut lives in the shortcuts section of
// shared/poutine-rules/rules/menu-actions.yaml, so the per-kind `accelerator` and `newAccelerator`
// fields leave the kind descriptors and the navigation registry. Dry run by default; --write applies.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const write = process.argv.includes('--write')
const targets = [
  ...readdirSync('kinds').filter((name) => name.endsWith('.kind.toml')).map((name) => [join('kinds', name), /^(?:accelerator|newAccelerator)\s*=.*\n/gm]),
  ['shared/poutine-rules/rules/navigation-registry.yaml', /^ {6}(?:accelerator|newAccelerator):.*\n/gm],
]
for (const [file, pattern] of targets) {
  const text = readFileSync(file, 'utf8')
  const removed = text.match(pattern) ?? []
  if (!removed.length) continue
  console.log(`${file}: ${removed.map((line) => line.trim()).join('; ')}`)
  if (write) writeFileSync(file, text.replace(pattern, ''))
}
