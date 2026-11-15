#!/usr/bin/env node
/**
 * Item 45: an escaping `void … .then` under src/components, src/app and src/learn
 * gets `.catch((error) => reportUiPromiseFailure(error))`, or logUiPromiseFailure
 * where the work is best-effort chrome or cleanup the caller already owns.
 * Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/45-ui-promise-owned.mjs
 *   node scripts/dev/codemods/45-ui-promise-owned.mjs --write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureNamedImport, ownUiPromiseChains, unownedUiPromiseThens } from '../../lib/uiPromiseOwned.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** Chains whose failure is not the thing the user just asked for. */
export const bestEffortFiles = new Set([
  'src/components/AssistantChatChrome.tsx',
  'src/components/ObjectReferenceControls.tsx',
  'src/app/useWorkspaceStartupChrome.ts',
  'src/app/useTranscription.tsx',
])

/**
 * Hand-owned: the rejection handler also settles a waiter or drops a pending save.
 * The codemod must not wrap those.
 */
export const skipFiles = new Set([
  'src/app/pendingSaves.ts',
  'src/app/useObjectDraft.ts',
  'src/app/routineDevices.ts',
  'src/app/useTranscription.tsx',
  'src/app/liveTranscriptController.ts',
  'src/app/useAppShellSideEffects.ts',
  'src/app/appNoticeStore.ts',
])

/**
 * @param {string} dir
 * @param {string[]} acc
 */
function filesUnder(dir, acc) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) filesUnder(full, acc)
    else if (/\.tsx?$/u.test(name) && !/\.(?:test|spec)\.tsx?$/u.test(name)) acc.push(full)
  }
  return acc
}

/**
 * @param {string} rel posix path from the repo root
 */
export function specifierFor(rel) {
  const fromDir = path.posix.dirname(rel)
  let spec = path.posix.relative(fromDir, 'src/app/appNoticeStore.ts').replace(/\.ts$/u, '')
  if (!spec.startsWith('.')) spec = `./${spec}`
  return spec
}

/**
 * @param {string} source
 * @param {string} rel
 */
export function ownFile(source, rel) {
  if (skipFiles.has(rel)) return source
  const scriptKind = rel.endsWith('.tsx') ? 'tsx' : 'ts'
  if (unownedUiPromiseThens(source, scriptKind) === 0) return source
  const reporter = bestEffortFiles.has(rel) ? 'logUiPromiseFailure' : 'reportUiPromiseFailure'
  const owned = ownUiPromiseChains(source, scriptKind, reporter)
  return ensureNamedImport(owned, specifierFor(rel), reporter)
}

function main() {
  const write = process.argv.includes('--write')
  const roots = ['src/components', 'src/app', 'src/learn'].map((dir) => path.join(repoRoot, dir))
  const files = roots.flatMap((dir) => filesUnder(dir, []))
  let changed = 0
  for (const file of files) {
    const rel = path.relative(repoRoot, file).split(path.sep).join('/')
    const source = fs.readFileSync(file, 'utf8')
    const next = ownFile(source, rel)
    if (next === source) continue
    changed += 1
    console.log(rel)
    if (write) fs.writeFileSync(file, next)
  }
  console.log(`${write ? 'wrote' : 'would write'} ${changed} file(s)`)
}

if (import.meta.main) main()
