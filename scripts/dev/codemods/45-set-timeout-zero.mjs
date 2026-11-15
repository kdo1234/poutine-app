#!/usr/bin/env node
/**
 * Item 45: zero-delay setTimeout sequencing becomes requestFrame (UI) or
 * queueMicrotask (services and scripts). A stored timer id is left alone.
 * Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/45-set-timeout-zero.mjs
 *   node scripts/dev/codemods/45-set-timeout-zero.mjs --write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rewriteZeroDelayTimeouts, setTimeoutZeroCount } from '../../lib/setTimeoutZero.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** The backup reminder stays. Item 45 does not edit this file. */
export const skipFiles = new Set([
  'src/app/AppOverlays.tsx',
  // The pattern lives here as data. Rewriting it would eat the codemod.
  'scripts/lib/setTimeoutZero.mjs',
  'scripts/dev/codemods/45-set-timeout-zero.mjs',
])

const roots = ['src', 'electron', 'scripts']
const sourceExt = /\.(?:[cm]?[jt]sx?)$/u

/**
 * @param {string} rel
 */
export function isTimeoutZeroSource(rel) {
  if (!sourceExt.test(rel)) return false
  if (skipFiles.has(rel)) return false
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel)) return false
  if (rel.startsWith('tests/') || rel.includes('/tests/') || rel.includes('/test/')) return false
  return true
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {string[]} out
 */
function walk(root, dir, out) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.generated') continue
    const rel = path.join(dir, entry.name).replaceAll('\\', '/')
    if (entry.isDirectory()) walk(root, rel, out)
    else if (isTimeoutZeroSource(rel)) out.push(rel)
  }
}

/**
 * @param {string} source
 * @param {string} rel
 */
export function ownFile(source, rel) {
  if (skipFiles.has(rel)) return source
  return rewriteZeroDelayTimeouts(source, rel)
}

function main() {
  const write = process.argv.includes('--write')
  /** @type {string[]} */
  const files = []
  for (const root of roots) walk(repoRoot, root, files)
  let changed = 0
  let before = 0
  let after = 0
  for (const rel of files) {
    const full = path.join(repoRoot, rel)
    const source = fs.readFileSync(full, 'utf8')
    const hits = setTimeoutZeroCount(source, rel)
    if (hits === 0 && !source.includes('window.setTimeout(() => callback(performance.now()), 0)') && !source.includes('window.setTimeout(callback, 0)')) continue
    const next = ownFile(source, rel)
    before += hits
    after += setTimeoutZeroCount(next, rel)
    if (next === source) {
      if (hits > 0) console.log(`skip ${rel} (${hits} stored)`)
      continue
    }
    changed += 1
    console.log(`${write ? 'write' : 'would write'} ${rel} ${hits} -> ${setTimeoutZeroCount(next, rel)}`)
    if (write) fs.writeFileSync(full, next)
  }
  console.log(`files ${changed}; zero-delay calls ${before} -> ${after}${write ? '' : ' (dry run)'}`)
}

if (import.meta.main) main()
