#!/usr/bin/env node
// UI-2 / check 117: a JSON text comparison of two values becomes deepEqual(a, b)
// (src/domain/deepEqual.ts), and a one-line wrapper around it is dropped for the owner.
// Usage: node scripts/dev/codemods/hcheck-117-deep-equal.mjs [--dry-run]
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const dryRun = process.argv.includes('--dry-run')
const owner = 'src/domain/deepEqual'
// file -> wrapper function names whose only job was the JSON comparison
const files = {
  'src/components/noteEditorLayout.ts': ['sameLayout'],
  'src/services/localObjectMergeHints.ts': ['sameObject'],
  'src/app/dirtyBaseTracking.ts': ['workspaceObjectsEqual'],
  'src/app/devInvariantRules.ts': ['sameValue'],
  'src/services/chatVault.ts': [],
  'src/components/AssistantChat.tsx': [],
  'src/domain/objectSchemas.ts': [],
  'src/domain/personContactEdit.ts': [],
  'electron/vaultWriteQueue.ts': [],
}
const operand = String.raw`JSON\.stringify\(((?:[^()]|\([^()]*\))*)\)`
const inline = new RegExp(`${operand}\\s*(===|!==)\\s*${operand}`, 'gu')

for (const [rel, wrappers] of Object.entries(files)) {
  let text = readFileSync(join(repo, rel), 'utf8')
  const before = text
  for (const name of wrappers) {
    const decl = new RegExp(`\\n(?:export )?function ${name}\\([^)]*\\)[^{]*\\{\\n  return JSON\\.stringify\\([^\\n]*\\)\\n\\}\\n`, 'u')
    if (!decl.test(text)) throw new Error(`${rel}: wrapper ${name} not found`)
    text = text.replace(decl, '\n').replace(new RegExp(`\\b${name}\\(`, 'gu'), 'deepEqual(')
  }
  text = text.replace(inline, (_m, a, op, b) => `${op === '!==' ? '!' : ''}deepEqual(${a}, ${b})`)
  if (text === before) throw new Error(`${rel}: nothing changed`)
  let spec = relative(dirname(join(repo, rel)), join(repo, owner))
  if (!spec.startsWith('.')) spec = `./${spec}`
  text = text.replace(/^import /mu, `import { deepEqual } from '${spec}'\nimport `)
  if (dryRun) console.log(`${rel}: would change`)
  else writeFileSync(join(repo, rel), text)
}
