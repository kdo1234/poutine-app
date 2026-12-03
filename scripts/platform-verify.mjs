#!/usr/bin/env node
// One commit, three systems (PORT-2). Each system runs its own required suites of
// config/test-platforms.json and records what passed against the commit's tree; landing on
// fix/review-findings (scripts/run/land.py) asks that macOS, Linux and Windows all have.
//
//   node scripts/platform-verify.mjs record [--suite a,b]   run what this system still owes HEAD
//   node scripts/platform-verify.mjs gated <commit> --suite a,b   record what a green gate ran on <commit>'s tree (tip-gate.py)
//   node scripts/platform-verify.mjs status [<commit>]      what each system still owes
//   node scripts/platform-verify.mjs check <commit> [--base <ref>] [--platforms darwin,...]   exit 1 while anything is owed
//   node scripts/platform-verify.mjs import <repository>    take the records another computer made
//
// A record is a JSON blob at refs/platform-verify/<tree>/<platform>: plain Git, no server. Another
// computer's records arrive by `import` (a fetch) from a folder or remote that has them.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { hostPlatform } from '../electron/platform/host.ts'
import { gitBin } from './lib/gitBin.mjs'
import { runWithTimeout } from './lib/runWithTimeout.mjs'
import { splitLines } from './lib/splitLines.mjs'
import { loadManifest, statusOn } from './test-platforms.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const namespace = 'refs/platform-verify'
const incoming = 'refs/platform-verify-incoming'
export const receiptRef = (tree, platform) => `${namespace}/${tree}/${platform}`

/** The suites `platform` owes before a landing: every one it runs, except those marked `"landing": false` (scheduled runs). */
export function requiredSuites(manifest, platform) {
  return manifest.suites.filter((suite) => suite.landing !== false && statusOn(suite, platform).status === 'run').map((suite) => suite.id)
}

/** What each system still owes, given its record (`records[platform]`, or none). */
export function owedSuites(manifest, records) {
  return manifest.platforms.flatMap((platform) => {
    const passed = records[platform]?.passed ?? {}
    const missing = requiredSuites(manifest, platform).filter((id) => !passed[id])
    return missing.length ? [{ platform, missing }] : []
  })
}

/** Markdown alone changes nothing a system runs; the documentation checks stay with the commit gate. */
export const needsVerification = (changedFiles) => changedFiles.some((file) => !file.endsWith('.md'))

export function mergedRecord(left, right) {
  return { ...left, ...right, passed: { ...left?.passed, ...right?.passed } }
}

async function git(cwd, args) {
  const result = await runWithTimeout(gitBin, args, { cwd, timeoutMs: 5 * 60_000, captureStdout: true, stdio: ['ignore', 'pipe', 'inherit'] })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed (${result.signal ?? `exit ${result.status}`})`)
  return result.stdout.trim()
}

const gitLines = async (cwd, args) => splitLines(await git(cwd, args)).filter(Boolean)

/** The record at `ref`, or null when there is none. One that cannot be read or parsed throws. */
export async function readRecord(cwd, ref) {
  const exists = await git(cwd, ['for-each-ref', '--format=%(refname)', ref])
  return exists ? JSON.parse(await git(cwd, ['cat-file', 'blob', ref])) : null
}

export async function writeRecord(cwd, ref, record) {
  const folder = mkdtempSync(join(tmpdir(), 'poutine-platform-record-'))
  try {
    const file = join(folder, 'record.json')
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
    await git(cwd, ['update-ref', ref, await git(cwd, ['hash-object', '-w', '--no-filters', file])])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

const treeOf = (cwd, commit) => git(cwd, ['rev-parse', '--verify', `${commit}^{tree}`])
async function recordsOf(cwd, manifest, tree) {
  const records = {}
  for (const platform of manifest.platforms) records[platform] = await readRecord(cwd, receiptRef(tree, platform))
  return records
}
const uncommitted = (cwd) => git(cwd, ['status', '--porcelain', '--untracked-files=normal'])

const systemNames = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }
const describeOwed = (owed) => owed.map(({ platform, missing }) => `${systemNames[platform] ?? platform} still owes ${missing.length}: ${missing.join(', ')}`)

/** Rewrites the record at `ref` with `change` applied to a copy of its passes; `fresh` starts one that is missing. */
async function updatePassed(cwd, ref, fresh, change) {
  const before = await readRecord(cwd, ref) ?? { ...fresh, passed: {} }
  await writeRecord(cwd, ref, { ...before, passed: change({ ...before.passed }) })
}

/** Logs what `platform` still owes the record at `ref`, and returns it. */
async function logOwed(cwd, manifest, platform, ref, log) {
  const owed = owedSuites({ ...manifest, platforms: [platform] }, { [platform]: await readRecord(cwd, ref) })
  for (const line of describeOwed(owed)) log(line)
  return owed
}

/** Runs one suite; 0 when every command of it passed. test-platforms.mjs limits each command's time. */
async function runSuite(cwd, platform, id) {
  const result = await runWithTimeout(process.execPath, ['scripts/test-platforms.mjs', 'run', '--platform', platform, '--suite', id], { cwd, timeoutMs: Infinity, endWithParent: true })
  return result.status ?? 1
}

export async function record({ cwd = repoRoot, platform = hostPlatform(), manifest = loadManifest(cwd), only = [], run = runSuite, log = console.log } = {}) {
  if (await uncommitted(cwd)) {
    log('platform-verify: commit or remove every change first, so the record names exactly what ran')
    return 2
  }
  const tree = await treeOf(cwd, 'HEAD')
  const ref = receiptRef(tree, platform)
  const required = requiredSuites(manifest, platform)
  const unknown = only.filter((id) => !required.includes(id))
  if (unknown.length) {
    log(`platform-verify: not required on ${platform}: ${unknown.join(', ')}`)
    return 64
  }
  const earlier = await readRecord(cwd, ref)
  const chosen = only.length ? only : required.filter((id) => !earlier?.passed?.[id])
  const failed = []
  for (const id of chosen) {
    const status = await run(cwd, platform, id)
    if (await uncommitted(cwd) || await treeOf(cwd, 'HEAD') !== tree) {
      log(`platform-verify: the files changed while ${id} ran, so it was not recorded; nothing after it ran`)
      return 2
    }
    if (status !== 0) failed.push(id)
    // A suite that fails now no longer counts, whatever it did before.
    await updatePassed(cwd, ref, { platform, tree }, (passed) => {
      if (status === 0) passed[id] = new Date().toISOString()
      else delete passed[id]
      return passed
    })
  }
  const owed = await logOwed(cwd, manifest, platform, ref, log)
  if (failed.length) log(`platform-verify: failed: ${failed.join(', ')}`)
  if (!owed.length) log(`platform-verify: ${platform} has passed everything it owes tree ${tree.slice(0, 12)}`)
  return owed.length ? 1 : 0
}

/**
 * Records suites a gate already ran and passed on `commit`'s tree: scripts/run/tip-gate.py after a green run, for the
 * suites its passed steps ran in full on this system, so a landing does not run them again. The checkout must be clean
 * and hold that tree (the one the gate ran on), and every suite must be one this system owes. The suites it does not
 * name stay owed and are listed; `record` runs them.
 */
export async function recordGated({ cwd = repoRoot, commit, suites, platform = hostPlatform(), manifest = loadManifest(cwd), log = console.log }) {
  if (await uncommitted(cwd)) {
    log('platform-verify: the checkout has uncommitted changes, so it is not the tree the gate ran; nothing recorded')
    return 2
  }
  const tree = await treeOf(cwd, commit)
  if (await treeOf(cwd, 'HEAD') !== tree) {
    log(`platform-verify: HEAD does not hold the tree of ${commit}, so nothing is recorded for it`)
    return 2
  }
  const required = requiredSuites(manifest, platform)
  const unknown = suites.filter((id) => !required.includes(id))
  if (!suites.length || unknown.length) {
    log(`platform-verify: not required on ${platform}: ${unknown.join(', ') || '(no suite named)'}`)
    return 64
  }
  const ref = receiptRef(tree, platform)
  const at = new Date().toISOString()
  await updatePassed(cwd, ref, { platform, tree }, (passed) => ({ ...passed, ...Object.fromEntries(suites.map((id) => [id, at])) }))
  log(`platform-verify: recorded ${suites.join(', ')} on ${platform} for tree ${tree.slice(0, 12)}`)
  await logOwed(cwd, manifest, platform, ref, log)
  return 0
}

/** `platforms` narrows which systems a check asks for (the run's state/land-platforms, a maintainer ruling); the rest stay owed and are named. */
export async function check({ cwd = repoRoot, commit = 'HEAD', base = null, manifest = loadManifest(cwd), platforms = null, log = console.log } = {}) {
  if (base) {
    const changed = await gitLines(cwd, ['diff', '--name-only', '--no-renames', base, commit])
    if (!needsVerification(changed)) {
      log('platform-verify: only Markdown changed, so no system has anything to run')
      return 0
    }
  }
  const tree = await treeOf(cwd, commit)
  const allOwed = owedSuites(manifest, await recordsOf(cwd, manifest, tree))
  const asked = platforms ?? manifest.platforms
  const unknown = asked.filter((platform) => !manifest.platforms.includes(platform))
  if (unknown.length) throw new Error(`platform-verify: unknown platform ${unknown.join(', ')} (known: ${manifest.platforms.join(', ')})`)
  const owed = allOwed.filter(({ platform }) => asked.includes(platform))
  if (!owed.length) {
    const waived = allOwed.filter(({ platform }) => !asked.includes(platform))
    for (const line of describeOwed(waived)) log(`${line} (not asked for this landing)`)
    log(`platform-verify: ${asked.map((platform) => systemNames[platform] ?? platform).join(', ')} passed tree ${tree.slice(0, 12)}`)
    return 0
  }
  for (const line of describeOwed(owed)) log(line)
  log(`platform-verify: on each of those systems, check out ${(await git(cwd, ['rev-parse', commit])).slice(0, 12)} and run: node scripts/platform-verify.mjs record`)
  log('platform-verify: then bring its records here: node scripts/platform-verify.mjs import <repository>')
  return 1
}

export async function importRecords({ cwd = repoRoot, source, log = console.log }) {
  await git(cwd, ['fetch', '--no-tags', '--quiet', source, `+${namespace}/*:${incoming}/*`])
  const refs = await gitLines(cwd, ['for-each-ref', '--format=%(refname)', incoming])
  for (const ref of refs) {
    const mine = `${namespace}${ref.slice(incoming.length)}`
    await writeRecord(cwd, mine, mergedRecord(await readRecord(cwd, mine), await readRecord(cwd, ref)))
    await git(cwd, ['update-ref', '-d', ref])
  }
  log(`platform-verify: took ${refs.length} record(s) from ${source}`)
  return 0
}

async function main([verb, ...rest]) {
  const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined)
  const first = rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined
  const suites = (option('--suite') ?? '').split(',').filter(Boolean)
  if (verb === 'record') return record({ only: suites })
  if (verb === 'gated' && first) return recordGated({ commit: first, suites })
  if (verb === 'status') {
    await check({ commit: first ?? 'HEAD' })
    return 0
  }
  if (verb === 'check' && first) {
    const platforms = (option('--platforms') ?? '').split(',').filter(Boolean)
    return check({ commit: first, base: option('--base') ?? null, platforms: platforms.length ? platforms : null })
  }
  if (verb === 'import' && first) return importRecords({ source: first })
  console.error('usage: node scripts/platform-verify.mjs record [--suite a,b] | gated <commit> --suite a,b | status [commit] | check <commit> [--base ref] [--platforms a,b] | import <repository>')
  return 64
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2))
