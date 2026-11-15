#!/usr/bin/env node
/**
 * SCAN-FIX: move the domain modules whose callers already live above domain.
 * Dry run by default. `--write` moves the files and rewrites relative imports.
 * A type-only import of workspaceQueryTools stays on the domain type module.
 */
import { spawnSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const root = process.cwd()
const write = process.argv.includes('--write')
const moves = [
  ['src/domain/objectPanelIdentity.ts', 'src/app/objectPanelIdentity.ts'],
  ['src/domain/dockItem.tsx', 'src/components/dockItem.tsx'],
  ['src/domain/dockItem.test.tsx', 'src/components/dockItem.test.tsx'],
  ['src/domain/codingAgentTools.ts', 'src/services/codingAgentTools.ts'],
  ['src/domain/anthropicWorkspaceTools.ts', 'src/services/anthropicWorkspaceTools.ts'],
  ['src/domain/codingAgentTools.test.ts', 'src/services/codingAgentTools.test.ts'],
  ['src/domain/workspaceQueryTools.ts', 'src/app/workspaceQueryTools.ts'],
  ['src/domain/workspaceQueryTools.test.ts', 'src/app/workspaceQueryTools.test.ts'],
]
const moveByOld = new Map(moves.map(([from, to]) => [resolve(root, from), resolve(root, to)]))
const oldByNew = new Map(moves.map(([from, to]) => [resolve(root, to), resolve(root, from)]))
const queryToolsType = resolve(root, 'src/domain/workspaceQueryTools.ts')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) walk(path, out)
    else if (/\.(ts|tsx)$/u.test(name)) out.push(path)
  }
  return out
}

function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromFile), spec)
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, join(base, 'index.ts'), join(base, 'index.tsx')]
  for (const candidate of candidates) {
    if (moveByOld.has(candidate) || candidate === queryToolsType) return candidate
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function statementAt(text, index) {
  let start = text.lastIndexOf('\n', index) + 1
  while (start > 0 && !/^\s*(?:import|export)\b/u.test(text.slice(start, index + 1))) {
    const prev = text.lastIndexOf('\n', start - 2) + 1
    if (prev >= start) break
    start = prev
    if (index - start > 800) break
  }
  return text.slice(start, index)
}

function isTypeOnly(statement) {
  return /^\s*import\s+type\b/u.test(statement) || /^\s*export\s+type\b/u.test(statement)
}

function specifier(fromDir, target) {
  let spec = relative(fromDir, target).replaceAll('\\', '/').replace(/\.tsx?$/u, '')
  if (!spec.startsWith('.')) spec = `./${spec}`
  return spec
}

const examples = []

function rewrite(text, oldFile, newFile) {
  const pattern = /(from\s+|import\s*\(\s*)(['"])(\.\.?\/[^'"]+)\2/gu
  let count = 0
  const next = text.replace(pattern, (full, lead, quote, spec, offset) => {
    const resolved = resolveImport(oldFile, spec)
    if (!resolved) return full
    const typeOnly = isTypeOnly(statementAt(text, offset))
    const keepQueryType = resolved === queryToolsType && typeOnly
    const importerMoved = oldFile !== newFile
    const targetMoved = moveByOld.has(resolved) && !keepQueryType
    if (!importerMoved && !targetMoved) return full
    const target = keepQueryType ? queryToolsType : (moveByOld.get(resolved) ?? resolved)
    const nextSpec = specifier(dirname(newFile), target)
    if (nextSpec === spec) return full
    count += 1
    if (examples.length < 200) examples.push(`${relative(root, newFile)}: ${spec} -> ${nextSpec}`)
    return `${lead}${quote}${nextSpec}${quote}`
  })
  return { text: next, count }
}

if (write) {
  for (const [from, to] of moves) {
    const moved = spawnSync(gitBin, ['mv', from, to], { cwd: root, encoding: 'utf8' })
    if (moved.status !== 0) {
      console.error(moved.stderr || moved.stdout)
      process.exit(moved.status || 1)
    }
  }
}

const discovered = walk(join(root, 'src'))
const targets = write ? discovered : discovered.map((file) => moveByOld.get(file) ?? file)
let touched = 0
const samples = []
for (const newFile of targets) {
  const oldFile = oldByNew.get(newFile) ?? newFile
  const readAt = existsSync(newFile) ? newFile : oldFile
  if (!existsSync(readAt)) continue
  const source = readFileSync(readAt, 'utf8')
  const { text, count } = rewrite(source, oldFile, newFile)
  if (count === 0) continue
  touched += 1
  if (samples.length < 20) samples.push(`${relative(root, newFile)} (${count})`)
  if (write) writeFileSync(newFile, text)
}
console.log(`${write ? 'wrote' : 'would rewrite'} ${touched} files`)
for (const sample of samples) console.log(sample)
if (!write) {
  for (const example of examples) console.log(example)
}
