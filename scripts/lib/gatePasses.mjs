import { splitLines } from './splitLines.mjs'
// Reusing a gate step's pass when its inputs have not changed (docs/testing-strategy.md, Compact
// gates for agents). A step that passes records the hash of its inputs: the tracked files' blob ids
// under the paths it reads, its normalised command, the gate's own code and the installed
// dependencies. The next gate in the same worktree skips a step whose hash matches a recorded pass.
// Any doubt runs the step: a dirty tree, an unreadable record, no installed lockfile, or
// POUTINE_GATE_FULL=1 (a merge batch or a tier end never reuses a pass).
// The commit gate's related vitest run reuses passes per test file instead: each test file that
// passes records the hash of the files it imports (directly or not, with their blob ids), its
// vitest projects, the gate code and the dependencies, and a later commit gate skips a selected
// test file whose hash is unchanged. A test file chosen for a reason other than its imports (it
// names a changed path, reads a mapped config file, or is a repo-wide guard) is keyed on the
// whole tree, so it runs again after any change, and so is a test file that reads repo files its
// imports do not name (`readsOutsideImports`). The key also holds the Node version, the file's
// snapshot file and the vitest configs. What no key can see (another file's leaked state in a
// shared worker, the clock, the network, env values, files outside the repo) is caught by the
// scheduled full run: a whole-suite run reuses passes only while the last run that reused none is
// younger than `fullRunMaxAgeHours`; a failed vitest run clears every recorded test file pass.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../../electron/atomicWrite.ts'
import { hostPlatform } from '../../electron/platform/host.ts'

/** Git pathspecs each kind of step reads. */
export const stepInputs = {
  /** A whole-suite vitest run, and the checks that read docs or a cited path: anything may be read. */
  all: ['.'],
  /** Concern owners, the path audit, popovers, native logging and dependency policy: not hand-written docs. */
  code: ['.', ':(exclude)docs'],
  /** tsc and both lints: the TypeScript, JavaScript and JSON files (configs and imported data included). */
  js: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs', '**/*.json'].map((glob) => `:(glob)${glob}`),
  /** Swift tests and SwiftLint: the Swift trees with their Package.resolved files, the lint configs and the runner. */
  swift: ['swift', 'mac', 'ios', '.swiftlint.yml', '.swiftformat', 'scripts/run-swift-tests.mjs', 'scripts/heavy-run.sh'],
  /** The simulator build: everything the app is built from, which leaves out the test files. */
  simulator: ['.', ':(exclude,glob)**/*.test.*', ':(exclude,glob)**/*.spec.*', ':(exclude)tests', ':(exclude)src/test'],
}

/** What every vitest file reads beside its imports (the configs and setup files): part of each test file's pass key. */
export const vitestHarnessPaths = [':(glob)vitest*.config.*', ':(glob)tsconfig*.json', 'src/test']

/** The gate's own code: a change to any of it invalidates every recorded pass. */
export const gateCodePaths = ['scripts/gate.mjs', 'scripts/lib', 'scripts/heavy-run.sh', 'package.json']

function sha(text) {
  return createHash('sha256').update(text).digest('hex')
}

function git(repo, args) {
  const result = spawnSync(gitBin, args, { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  return result.status === 0 ? result.stdout : null
}

/**
 * The hash of the index's blob ids under `pathspecs` (git pathspecs: ls-tree takes no glob or
 * exclude magic), or null when git fails. The store only hashes a clean tree, where the index is HEAD.
 * A nested array is several pathspec groups hashed together: a negative pathspec cannot be
 * re-opened, so a file inside an excluded directory is a second group.
 */
export function inputHash(repo, inputs) {
  const groups = Array.isArray(inputs?.[0]) ? inputs : [inputs]
  const parts = []
  for (const pathspecs of groups) {
    const listing = git(repo, ['ls-files', '--stage', '--full-name', '--', ...pathspecs])
    if (listing === null) return null
    parts.push(listing)
  }
  return sha(parts.join('\u0000'))
}

/** `inputHash` for one pathspec group. */
export function treeHash(repo, pathspecs) {
  return inputHash(repo, pathspecs)
}

/** True when the working tree has no change against HEAD (tracked or untracked, ignored files aside). */
export function treeIsClean(repo) {
  const status = git(repo, ['status', '--porcelain', '--untracked-files=normal'])
  return status !== null && status.trim() === ''
}

/**
 * A piece's command line with this run's log folder and
 * checkout replaced and the worker count left out, so two runs compare equal.
 */
export function normalisedCommand(piece, { root, logDir }) {
  const strip = (text) => String(text).split(logDir).join('<log>').split(root).join('<root>')
  const env = Object.entries(piece.env ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${strip(value)}`)
  const line = [piece.command, ...(piece.args ?? [])]
  return [...line.filter((arg) => !String(arg).startsWith('--maxWorkers=')).map(strip), ...env].join('\u0000')
}

/** The pass key of one step: its id, normalised command, inputs, the gate code and the dependencies. */
export function passKey({ id, command, inputs, gateCode, dependencies }) {
  return sha(JSON.stringify({ id, command, inputs, gateCode, dependencies }))
}

function recordPath(dir, id) {
  return join(dir, `${id.replace(/[^\w.-]/gu, '_')}.json`)
}

/** The recorded passes of one step, newest first; [] when there is none or the file is unreadable. */
function readRecords(dir, id) {
  const file = recordPath(dir, id)
  if (!existsSync(file)) return []
  try {
    const records = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(records) ? records.filter((record) => typeof record?.key === 'string' && typeof record?.at === 'string') : []
  } catch {
    // best-effort: a pass record that cannot be read is empty
    return []
  }
}

/** Passes kept per step: a branch switched back and forth still finds its earlier pass. */
export const passesKeptPerStep = 8

/** The record of a pass with exactly `key`, or null. */
export function findPass(dir, id, key) {
  return readRecords(dir, id).find((record) => record.key === key) ?? null
}

/** Writes `text` with the atomic-write owner (electron/atomicWrite.ts); false when it cannot. */
function writeText(file, text) {
  try {
    writeFileAtomicSync(file, text, { mode: 0o644, fsync: false })
    return true
  } catch {
    // best-effort: recording a pass must not fail the gate
    return false
  }
}

/** Writes `value` as JSON; false when it cannot. */
function writeRecords(file, value) {
  return writeText(file, `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * Records a pass of `id` under `key`. A record that cannot be written (a symlinked cache, a full
 * disk) is left out: the step then runs again next time, which is the safe side.
 */
export function recordPass(dir, id, key, at = new Date()) {
  const records = [{ key, at: at.toISOString() }, ...readRecords(dir, id).filter((record) => record.key !== key)].slice(0, passesKeptPerStep)
  return writeRecords(recordPath(dir, id), records)
}

/** The line a reused step prints. */
export function unchangedLine(id, record, width = 18) {
  const at = record.at.replace('T', ' ').slice(0, 16)
  return `PASS ${id.padEnd(width)} unchanged since ${at} UTC (${record.key.slice(0, 10)})`
}

/** Passes kept per test file. */
export const passesKeptPerTestFile = 4

/** The per-test-file passes of step `id`: { [test file]: [{ key, at }] }, {} when unreadable. */
function readTestFileRecords(dir, id) {
  const file = recordPath(dir, `${id}-files`)
  if (!existsSync(file)) return {}
  try {
    const records = JSON.parse(readFileSync(file, 'utf8'))
    return records && typeof records === 'object' && !Array.isArray(records) ? records : {}
  } catch {
    // best-effort: a pass map that cannot be read is empty
    return {}
  }
}

/** The recorded pass of each test file in `keys` (test file to key) whose key matches. */
export function findTestFilePasses(dir, id, keys) {
  const records = readTestFileRecords(dir, id)
  const found = new Map()
  for (const [test, key] of keys) {
    const record = Array.isArray(records[test]) ? records[test].find((entry) => entry?.key === key && typeof entry.at === 'string') : null
    if (record) found.set(test, record)
  }
  return found
}

/** Records a pass of each test file in `passed` under its key in `keys`; files without a key are left out. */
export function recordTestFilePasses(dir, id, keys, passed, at = new Date()) {
  const records = readTestFileRecords(dir, id)
  let added = 0
  for (const test of passed) {
    const key = keys.get(test)
    if (!key) continue
    const kept = Array.isArray(records[test]) ? records[test].filter((entry) => entry?.key !== key) : []
    records[test] = [{ key, at: at.toISOString() }, ...kept].slice(0, passesKeptPerTestFile)
    added += 1
  }
  return added === 0 || writeRecords(recordPath(dir, `${id}-files`), records)
}

/**
 * Brings the test file passes recorded in the `fromDirs` stores into the `dir` store (a landing stacks branches checked in
 * other worktrees and checks the stack in one of them). A pass is keyed on content, so it is valid in any worktree whose
 * key matches; a key that does not match is never found. Returns the number of passes added.
 */
export function mergeTestFilePasses(dir, fromDirs, id = 'vitest') {
  const records = readTestFileRecords(dir, id)
  let added = 0
  for (const from of fromDirs) {
    for (const [test, entries] of Object.entries(readTestFileRecords(from, id))) {
      const have = Array.isArray(records[test]) ? records[test] : []
      const fresh = (Array.isArray(entries) ? entries : []).filter((entry) => typeof entry?.key === 'string' && typeof entry.at === 'string' && !have.some((kept) => kept.key === entry.key))
      if (!fresh.length) continue
      const merged = have.concat(fresh).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
      records[test] = merged.slice(0, passesKeptPerTestFile)
      added += fresh.length
    }
  }
  return added === 0 || writeRecords(recordPath(dir, `${id}-files`), records) ? added : 0
}

/** Each tracked file's blob id (`git ls-files --stage`), or null when git fails. */
function blobIds(repo) {
  const listing = git(repo, ['ls-files', '--stage', '--full-name'])
  if (listing === null) return null
  const blobs = new Map()
  for (const line of splitLines(listing)) {
    const tab = line.indexOf('\t')
    if (tab > 0) blobs.set(line.slice(tab + 1), line.slice(0, tab).split(' ')[1])
  }
  return blobs
}

/**
 * The pass key of one test file: its path, its vitest projects, the gate code, the dependencies,
 * and its inputs: the blob id of each file it imports (an untracked one hashed by content), or the
 * whole tree for a test file chosen for a reason other than its imports; and `harness`, the vitest
 * configs and setup files (vitestHarnessPaths).
 */
export function testFileKey({ id, test, projects, inputs, harness, gateCode, dependencies, runtime }) {
  return sha(JSON.stringify({ id, test, projects, inputs, harness, gateCode, dependencies, runtime }))
}

/** The Node version and platform a pass was made on: another Node runs the tests again. */
export function runtimeIdentity() {
  return `${process.version} ${hostPlatform()} ${process.arch}`
}

const fileApis = /\b(?:readFileSync|readdirSync|existsSync|statSync|lstatSync|readFile|readdir|globSync|opendir|createReadStream|copyFileSync|cpSync)\b/u
const repoAnchors = /import\.meta\.(?:url|dirname|filename)|__dirname|__filename|process\.cwd|repoRoot|fileURLToPath/u
const otherReaders = /toMatchFileSnapshot|import\.meta\.glob|\?raw\b|node:child_process|\bexecFileSync|\bspawnSync|\bexecSync|\bls-files\b/u

/**
 * True when a test file's source can read repo files that its imports do not name: a file API with
 * a path anchored on the checkout, a file snapshot, a vite glob or raw import, or a child process
 * (a script reads what it likes). Such a file is keyed on the whole tree, not on its imports.
 */
export function readsOutsideImports(text) {
  return (fileApis.test(text) && repoAnchors.test(text)) || otherReaders.test(text)
}

/** The snapshot file vitest keeps beside `test` (`dir/__snapshots__/name.snap`). */
export function snapshotPath(test) {
  const slash = test.lastIndexOf('/')
  return `${test.slice(0, slash + 1)}__snapshots__/${test.slice(slash + 1)}.snap`
}

/** Hours a recorded full run keeps whole-suite reuse allowed (POUTINE_GATE_FULL_RUN_HOURS, default 24). */
export function fullRunMaxAgeHours(env = process.env) {
  const hours = Number(env.POUTINE_GATE_FULL_RUN_HOURS)
  return Number.isFinite(hours) && hours > 0 ? hours : 24
}

const fullRunFile = (dir) => join(dir, 'full-run.txt')

/** True when no run that reused nothing passed within `maxHours`: the next whole-suite run reuses nothing. */
export function fullRunDue(dir, maxHours, now = new Date()) {
  const file = fullRunFile(dir)
  const at = existsSync(file) ? Date.parse(readFileSync(file, 'utf8').trim()) : Number.NaN
  return !(Number.isFinite(at) && at <= now.getTime() && now.getTime() - at < maxHours * 3_600_000)
}

/** Notes that a whole-suite run that reused nothing passed now (the stamp is the ISO time). */
export function noteFullRun(dir, now = new Date()) {
  return writeText(fullRunFile(dir), `${now.toISOString()}\n`)
}

/** Forgets every recorded test file pass of step `id` and the full-run stamp: a failure leaves nothing to trust. */
export function clearTestFilePasses(dir, id) {
  writeRecords(recordPath(dir, `${id}-files`), {})
  writeText(fullRunFile(dir), '')
}

/**
 * A pass store for one gate run in `root`, or a store that never reuses and never records when
 * reuse is off: POUTINE_GATE_FULL=1, a dirty tree, or the gate code or installed dependencies
 * cannot be hashed. The runner takes a piece's key once, before it runs (`keyFor`, null for a
 * piece without `inputs`), looks it up, and records that same key when the piece passes.
 * `testFileKeys(id, files, projects)` keys each test file of a related run (`files`: [test file,
 * its imports or null for the whole tree]); `findTestFiles` and `recordTestFiles` use those keys.
 */
export function passStore({ root, logDir, dir, env = process.env }) {
  const off = (reason) => ({ reason, active: false, keyFor: () => null, lookup: async () => null, record: () => {}, testFileKeys: () => new Map(), findTestFiles: () => new Map(), recordTestFiles: () => {}, clearTestFiles: () => {}, fullRunDue: () => true, noteFullRun: () => {} })
  // POUTINE_GATE_FULL=1 (a merge batch or a tier end) reuses nothing, but records its test file passes and its full run.
  const reuse = env.POUTINE_GATE_FULL !== '1'
  if (!treeIsClean(root)) return off('the tree has changes against HEAD')
  const gateCode = treeHash(root, gateCodePaths)
  const lockfile = join(root, 'node_modules', '.package-lock.json')
  if (gateCode === null || !existsSync(lockfile)) return off('the gate code or the installed dependencies cannot be hashed')
  const dependencies = sha(readFileSync(lockfile))
  const tree = git(root, ['rev-parse', 'HEAD^{tree}'])?.trim() || null
  const trees = new Map()
  const inputsHash = (inputs) => {
    const name = JSON.stringify(inputs)
    if (!trees.has(name)) trees.set(name, inputHash(root, inputs))
    return trees.get(name)
  }
  let blobs
  const blobOf = (path) => {
    blobs ??= blobIds(root) ?? new Map()
    if (blobs.has(path)) return blobs.get(path)
    const file = join(root, path)
    return existsSync(file) ? `content:${sha(readFileSync(file))}` : null
  }
  const runtime = runtimeIdentity()
  const wholeTree = (test, imports) => !imports || (existsSync(join(root, test)) && readsOutsideImports(readFileSync(join(root, test), 'utf8')))
  const testFileKeys = (id, files, projects) => {
    const keys = new Map()
    const harness = inputsHash(vitestHarnessPaths)
    if (harness === null) return keys
    for (const [test, imports] of files) {
      const snapshot = snapshotPath(test)
      const inputs = wholeTree(test, imports) ? tree && `tree:${tree}` : [...imports.map((path) => [path, blobOf(path)]), [snapshot, blobOf(snapshot) ?? 'none']]
      if (!inputs || (Array.isArray(inputs) && inputs.some(([, blob]) => blob === null))) continue
      keys.set(test, testFileKey({ id, test, projects, inputs, harness, gateCode, dependencies, runtime }))
    }
    return keys
  }
  const keyFor = (piece) => {
    if (!piece.inputs) return null
    const inputs = inputsHash(piece.inputs)
    if (inputs === null) return null
    return passKey({ id: piece.id, command: normalisedCommand(piece, { root, logDir }), inputs, gateCode, dependencies })
  }
  const maxHours = fullRunMaxAgeHours(env)
  return {
    reason: reuse ? '' : 'POUTINE_GATE_FULL=1',
    active: true,
    keyFor: (piece) => (reuse ? keyFor(piece) : null),
    lookup: async (piece, key) => (reuse && key ? findPass(dir, piece.id, key) : null),
    record: (piece, key) => {
      if (reuse && key) recordPass(dir, piece.id, key)
    },
    testFileKeys,
    findTestFiles: (id, keys) => (reuse ? findTestFilePasses(dir, id, keys) : new Map()),
    recordTestFiles: (id, keys, passed) => recordTestFilePasses(dir, id, keys, passed),
    clearTestFiles: (id) => clearTestFilePasses(dir, id),
    fullRunDue: () => !reuse || fullRunDue(dir, maxHours),
    noteFullRun: () => noteFullRun(dir),
  }
}
