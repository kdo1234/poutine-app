#!/usr/bin/env node
/**
 * SCAN-FIX: move the app modules that platform and services import.
 * Dry run by default. `--write` moves the files and rewrites importers.
 * Workspace panel types stay in src/platform/workspacePanel.ts; `./types`
 * inside a moved module is retargeted there, not back up to src/app.
 */
import { spawnSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const root = process.cwd()
const write = process.argv.includes('--write')
const moves = [
  ['src/app/objectPanelIdentity.ts', 'src/platform/objectPanelIdentity.ts'],
  ['src/app/objectPanelIdentity.test.ts', 'src/platform/objectPanelIdentity.test.ts'],
  ['src/app/vaultIdentity.ts', 'src/platform/vaultIdentity.ts'],
  ['src/app/vaultIdentity.test.ts', 'src/platform/vaultIdentity.test.ts'],
  ['src/app/appSettingsStorage.ts', 'src/platform/appSettingsStorage.ts'],
  ['src/app/appSettingsStorage.test.ts', 'src/platform/appSettingsStorage.test.ts'],
  ['src/app/appCommandRequests.ts', 'src/platform/appCommandRequests.ts'],
  ['src/app/appCommandRequests.test.ts', 'src/platform/appCommandRequests.test.ts'],
  ['src/app/lanPairingInvitation.ts', 'src/platform/lanPairingInvitation.ts'],
  ['src/app/lanPairingInvitation.test.ts', 'src/platform/lanPairingInvitation.test.ts'],
  ['src/app/invariantProbe.ts', 'src/platform/invariantProbe.ts'],
  ['src/app/localObjectMergeHints.ts', 'src/services/localObjectMergeHints.ts'],
  ['src/app/localObjectMergeHints.test.ts', 'src/services/localObjectMergeHints.test.ts'],
]
const moveByOld = new Map(moves.map(([from, to]) => [resolve(root, from), resolve(root, to)]))
const oldByNew = new Map(moves.map(([from, to]) => [resolve(root, to), resolve(root, from)]))
const skipDirs = new Set(['node_modules', 'dist', 'ios', '.git', 'public', 'coverage', 'DerivedData', 'build', '.codex'])
const skipFiles = new Set([
  resolve(root, 'config/duplication-baseline.json'),
  resolve(root, 'config/sibling-test-covered-elsewhere.json'),
])
const bareMoves = moves
  .map(([from, to]) => [from.replace(/\.tsx?$/u, ''), to.replace(/\.tsx?$/u, '')])
  .sort((left, right) => right[0].length - left[0].length)

const typeFixes = new Map([
  ['src/platform/objectPanelIdentity.ts', [
    ["import type { WorkspacePanel } from './types'", "import type { WorkspacePanel } from './workspacePanel'"],
  ]],
  ['src/platform/objectPanelIdentity.test.ts', [
    ["import type { WorkspacePanel } from './types'", "import type { WorkspacePanel } from './workspacePanel'"],
  ]],
  ['src/platform/vaultIdentity.test.ts', [
    ["import type { PersistedTabLayout } from './types'", "import type { PersistedTabLayout } from './workspacePanel'"],
  ]],
  ['src/platform/vaultIdentity.ts', [
    [
      "import type { PersistedTabLayout, SavedWindowSidebar, TaskEvalViewerTab, UtilityPanelType, WorkspacePanel, WorkspaceSection } from './types'",
      "import type { PersistedTabLayout, SavedWindowSidebar, WorkspacePanel, WorkspaceSection } from './workspacePanel'\nimport type { TaskEvalNavTab as TaskEvalViewerTab } from '../domain/taskEvalNavTabs'\nimport type { UtilityPanelType } from '../domain/workspacePanelChrome'",
    ],
  ]],
])

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (skipDirs.has(name) || name === 'codemods') continue
    const path = join(dir, name)
    if (skipFiles.has(path)) continue
    const stat = statSync(path)
    if (stat.isDirectory()) walk(path, out)
    else if (stat.size <= 2_000_000 && /\.(?:ts|tsx|mjs|cjs|js|md|json)$/u.test(name)) out.push(path)
  }
  return out
}

function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromFile), spec)
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, join(base, 'index.ts'), join(base, 'index.tsx')]
  for (const candidate of candidates) {
    if (moveByOld.has(candidate)) return candidate
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function specifier(fromDir, target) {
  let spec = relative(fromDir, target).replaceAll('\\', '/').replace(/\.tsx?$/u, '')
  if (!spec.startsWith('.')) spec = `./${spec}`
  return spec
}

function rewriteImports(text, oldFile, newFile) {
  if (!/\.(?:ts|tsx|mjs|cjs|js)$/u.test(newFile)) return { text, count: 0 }
  const pattern = /(from\s+|import\s*\(\s*|import\s+)(['"])(\.\.?\/[^'"]+)\2/gu
  let count = 0
  const next = text.replace(pattern, (full, lead, quote, spec) => {
    const resolved = resolveImport(oldFile, spec)
    if (!resolved) return full
    const importerMoved = oldFile !== newFile
    const targetMoved = moveByOld.has(resolved)
    if (!importerMoved && !targetMoved) return full
    const target = moveByOld.get(resolved) ?? resolved
    const nextSpec = specifier(dirname(newFile), target)
    if (nextSpec === spec) return full
    count += 1
    return `${lead}${quote}${nextSpec}${quote}`
  })
  return { text: next, count }
}

function replacePaths(text) {
  let count = 0
  let next = text
  for (const [from, to] of bareMoves) {
    const re = new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![A-Za-z0-9_])`, 'gu')
    next = next.replace(re, () => {
      count += 1
      return to
    })
  }
  return { text: next, count }
}

function applyTypeFixes(text, newFile) {
  const fixes = typeFixes.get(relative(root, newFile))
  if (!fixes) return { text, count: 0 }
  let count = 0
  let next = text
  for (const [from, to] of fixes) {
    if (!next.includes(from)) continue
    next = next.replaceAll(from, to)
    count += 1
  }
  return { text: next, count }
}

if (write) {
  for (const [from, to] of moves) {
    if (!existsSync(from) && existsSync(to)) continue
    const moved = spawnSync(gitBin, ['mv', from, to], { cwd: root, encoding: 'utf8' })
    if (moved.status !== 0) {
      console.error(moved.stderr || moved.stdout)
      process.exit(moved.status || 1)
    }
  }
}

const roots = ['src', 'electron', 'scripts', 'docs', 'tests', 'swift', 'mac', 'eslint-rules'].map((dir) => join(root, dir))
const discovered = roots.flatMap((dir) => walk(dir))
const targets = write ? discovered : discovered.map((file) => moveByOld.get(file) ?? file)
let touched = 0
let replacements = 0
const samples = []
for (const newFile of targets) {
  const oldFile = oldByNew.get(newFile) ?? newFile
  const readAt = existsSync(newFile) ? newFile : oldFile
  if (!existsSync(readAt)) continue
  const source = readFileSync(readAt, 'utf8')
  const typed = applyTypeFixes(source, newFile)
  const imported = rewriteImports(typed.text, oldFile, newFile)
  const paths = replacePaths(imported.text)
  const count = typed.count + imported.count + paths.count
  if (count === 0 || paths.text === source) continue
  touched += 1
  replacements += count
  if (samples.length < 40) samples.push(`${relative(root, newFile)} (${count})`)
  if (write) writeFileSync(newFile, paths.text)
}
console.log(`${write ? 'wrote' : 'would rewrite'} ${touched} files, ${replacements} replacements`)
for (const sample of samples) console.log(sample)
