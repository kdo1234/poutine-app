#!/usr/bin/env node
// UI-2 / check 117: a module-level `const listeners = new Set<() => void>()` with its emit loop and
// subscribe function becomes a `createChangeSignal()` (src/domain/externalStore.ts). A file the
// plain pattern does not cover entirely is reported and left alone.
// Usage: node scripts/dev/codemods/hcheck-117-external-store.mjs [--dry-run] <file>...
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { splitLines } from '../../lib/splitLines.mjs'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const dryRun = process.argv.includes('--dry-run')
const files = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const ownerFile = join(repo, 'src/domain/externalStore')

for (const rel of files) {
  const abs = join(repo, rel)
  let text = readFileSync(abs, 'utf8')
  const name = /^[ \t]*(?:const|let) (\w+) = new Set<\(\) => void>\(\)$/mu.exec(text)?.[1]
  if (!name) { console.log(`SKIP ${rel}: no plain listener set`); continue }
  const signal = `${name === 'listeners' ? 'changes' : name}`
  const set = String.raw`\b${name}\b`
  text = text.replace(new RegExp(`^([ \\t]*)(const|let) ${name} = new Set<\\(\\) => void>\\(\\)$`, 'mu'), `$1const ${signal} = createChangeSignal()`)
  // for (const listener of listeners) listener()   |   for (const l of [...listeners]) l()
  text = text.replace(new RegExp(`for \\(const (\\w+) of (?:\\[\\.\\.\\.${name}\\]|${name})\\) \\1\\(\\)`, 'gu'), `${signal}.notify()`)
  // listeners.add(listener)\n  return () => { listeners.delete(listener) }   (or => listeners.delete(listener))
  text = text.replace(new RegExp(`${name}\\.add\\((\\w+)\\)\\n(\\s*)return \\(\\) => (?:\\{ ${name}\\.delete\\(\\1\\) \\}|${name}\\.delete\\(\\1\\))`, 'gu'), `return ${signal}.subscribe($1)`)
  text = text.replace(new RegExp(`${name}\\.add\\((\\w+)\\)\\n(\\s*)return \\(\\) => \\{\\n\\s*${name}\\.delete\\(\\1\\)\\n\\s*\\}`, 'gu'), `return ${signal}.subscribe($1)`)
  text = text.replace(new RegExp(`${name}\\.forEach\\(\\((\\w+)\\) => \\1\\(\\)\\)`, 'gu'), `${signal}.notify()`)
  text = text.replace(new RegExp(`${name}\\.clear\\(\\)`, 'gu'), `${signal}.clear()`)
  if (new RegExp(set, 'u').test(text.replaceAll(signal, ''))) {
    const left = splitLines(text).map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => new RegExp(set, 'u').test(line) && !line.includes(signal))
    console.log(`SKIP ${rel}: still uses ${name}: ${left.slice(0, 3).map(({ n, line }) => `${n}:${line.trim()}`).join(' | ')}`)
    continue
  }
  let spec = relative(dirname(abs), ownerFile)
  if (!spec.startsWith('.')) spec = `./${spec}`
  text = text.replace(/^import /mu, `import { createChangeSignal } from '${spec}'\nimport `)
  if (!text.includes('import { createChangeSignal }')) text = `import { createChangeSignal } from '${spec}'\n${text}`
  console.log(`${dryRun ? 'WOULD ' : ''}OK ${rel}`)
  if (!dryRun) writeFileSync(abs, text)
}
