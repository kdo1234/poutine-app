#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// The run-end proof of plan 59 (card A1). Usage:
//   node scripts/dev/cfg-proof.mjs <prev> [--allow-removed <path substring>]... [--titles <file>]
// <prev> is the previous run's tag (or any revision). It checks what changed between <prev> and HEAD:
//   1. every commit that touches a contract, a snapshot or a golden file carries a `Snapshot-Change:` trailer;
//   2. no strict ratchet pin rose;
//   3. no test title was removed (a removal under `--allow-removed <substring>` of its file path is listed as allowed);
//   4. the hash of each generated Swift bundle (merge, index), for the record: a change is reported, never a problem.
// A coordinator commit after <prev> (master section 3: the stage-end pin commit, a fix card, urgent work) moves the
// starting point of checks 2 and 3 to the newest such commit, so pins it set and tests it changed aren't this run's.
// It saves HEAD's test titles to <proof dir>/titles-<HEAD sha>.txt (the next run's baseline) and its own
// output to <proof dir>/<HEAD sha>.txt. The proof dir is CFG/proof under the run folder beside the checkout.
// Exit 0: nothing to explain. Exit 1: a problem line says what. Output is one screen.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { gitBin } from '../lib/gitBin.mjs'
import { runDirBeside } from './runDir.mjs'
import { isSnapshotPath } from '../lib/snapshotPaths.mjs'
import { classifyPinRaises, readPinFiles, readPinFilesAt } from '../lib/ratchetPins.mjs'

const pinsSubject = 'fix: the ratchet pins are what the tip measures'
const pinsFile = 'config/principle-ratchets.json'
const generatedSwiftBundles = [
  { label: 'merge bundle', path: 'swift/PoutineGitCore/Sources/PoutineGitCore/PoutineMergeBundle.generated.swift' },
  { label: 'index bundle', path: 'swift/PoutineIndexCore/Sources/PoutineIndexEngine/PoutineIndexBundle.generated.swift' },
]

/** One line per generated bundle: `<label> sha256: <before> -> <after>`, with `absent` where the file does not exist; `contentAt(bundle, rev)` is its text or null. */
export function bundleHashLines(bundles, contentAt, before, after) {
  const hash = (bundle, rev) => {
    const text = contentAt(bundle, rev)
    return text === null ? 'absent' : createHash('sha256').update(text).digest('hex').slice(0, 12)
  }
  return bundles.map((bundle) => `${bundle.label} sha256: ${hash(bundle, before)} -> ${hash(bundle, after)}`)
}

/** The commits (`{ hash, files, trailers }`) that touch a snapshot path and have no `Snapshot-Change: <why>` trailer; each with the paths. */
export function commitsMissingSnapshotTrailer(commits) {
  return commits
    .map((commit) => ({ hash: commit.hash, paths: commit.files.filter(isSnapshotPath), explained: /^Snapshot-Change: \S/mu.test(commit.trailers) }))
    .filter((commit) => commit.paths.length > 0 && !commit.explained)
}

/** True for a commit (`{ subject, files, trailers }`) the coordinator put on item/CFG between runs: the tip gate's pin commit, or a `CFG-fix-<n>` unit. */
export function isCoordinatorCommit(commit) {
  if (commit.subject === pinsSubject) return true
  if (/^Plan-Item: CFG-fix-\S/mu.test(commit.trailers)) return true
  return commit.files.length > 0 && commit.files.every((file) => file === pinsFile)
}

/** The hash the pin check starts from, then the hashes whose saved test titles to try in order: newest coordinator commit first, `prevSha` last; `headSha` is never a base (it would compare HEAD with itself). `commits` is oldest first. */
export function proofStart(prevSha, commits, headSha) {
  const coordinator = commits.filter((commit) => commit.hash !== headSha && isCoordinatorCommit(commit)).map((commit) => commit.hash).reverse()
  return { pinBase: coordinator[0] ?? prevSha, titleBases: [...coordinator, prevSha] }
}

/** `vitest list --json` entries as sorted `path :: full name` lines, paths relative to `root`; a newline in a name is written as the two characters `\\n`, so one title is one line. */
export function titleLines(entries, root) {
  return entries.map((entry) => `${relative(root, entry.file).split(sep).join('/')} :: ${entry.name.replaceAll('\r', '\\r').replaceAll('\n', '\\n')}`).sort()
}

/** The titles in `before` that `after` has fewer of (a title may repeat), and the count of titles added. */
export function titleDiff(before, after) {
  const counts = new Map()
  for (const line of after) counts.set(line, (counts.get(line) ?? 0) + 1)
  const removed = []
  for (const line of before) {
    const left = counts.get(line) ?? 0
    if (left > 0) counts.set(line, left - 1)
    else removed.push(line)
  }
  const added = [...counts.values()].reduce((sum, count) => sum + count, 0)
  return { removed, added }
}

function main(argv) {
  const root = execFileSync(gitBin, ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const git = (...args) => execFileSync(gitBin, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const args = argv.slice(2)
  const prev = args[0]
  if (!prev || prev.startsWith('--')) {
    console.error('usage: node scripts/dev/cfg-proof.mjs <prev tag> [--allow-removed <path substring>]... [--titles <file>]')
    return 2
  }
  const allowed = args.flatMap((arg, index) => (arg === '--allow-removed' && args[index + 1] ? [args[index + 1]] : []))
  const titlesIndex = args.indexOf('--titles')
  const titlesOverride = titlesIndex >= 0 ? args[titlesIndex + 1] : undefined
  const prevSha = git('rev-parse', `${prev}^{commit}`).trim()
  const headSha = git('rev-parse', 'HEAD').trim()
  const runDir = runDirBeside(root)
  const proofDir = runDir ? join(runDir, 'tasks', 'CFG', 'proof') : join(tmpdir(), 'cfg-proof')
  mkdirSync(proofDir, { recursive: true })
  const lines = [`cfg-proof ${prev} (${prevSha.slice(0, 9)}) .. HEAD (${headSha.slice(0, 9)})`]
  const problems = []

  const hashes = splitLines(git('rev-list', '--reverse', `${prevSha}..HEAD`)).filter(Boolean)
  const commits = hashes.map((hash) => ({
    hash,
    subject: git('log', '-1', '--format=%s', hash).trim(),
    files: splitLines(git('diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', hash)).filter(Boolean),
    trailers: git('log', '-1', '--format=%(trailers:only,unfold)', hash),
  }))
  lines.push(`commits: ${commits.length}`)
  const start = proofStart(prevSha, commits, headSha)
  if (start.titleBases.length > 1) lines.push(`coordinator commits after ${prev}: ${start.titleBases.length - 1}; pins compared from ${start.pinBase.slice(0, 9)}`)

  for (const commit of commitsMissingSnapshotTrailer(commits)) {
    problems.push(`${commit.hash.slice(0, 9)} changes ${commit.paths.slice(0, 3).join(', ')}${commit.paths.length > 3 ? ` and ${commit.paths.length - 3} more` : ''} with no "Snapshot-Change: <why>" trailer`)
  }
  const explained = commits.filter((commit) => commit.files.some(isSnapshotPath) && /^Snapshot-Change: \S/mu.test(commit.trailers))
  for (const commit of explained) lines.push(`snapshot change ${commit.hash.slice(0, 9)}: ${splitLines(commit.trailers).find((line) => line.startsWith('Snapshot-Change:'))}`)

  const raises = classifyPinRaises(readPinFilesAt(root, start.pinBase), readPinFiles(root))
  for (const raise of raises.raises) problems.push(raise)
  lines.push(`ratchets: ${raises.raises.length} strict pins rose, ${raises.allowed.length} rises allowed by a changed definition`)

  const bundleContentAt = (bundle, rev) => (git('ls-tree', rev, '--', bundle.path).trim() ? git('show', `${rev}:${bundle.path}`) : null)
  lines.push(...bundleHashLines(generatedSwiftBundles, bundleContentAt, prevSha, 'HEAD'))

  const scratch = mkdtempSync(join(tmpdir(), 'cfg-proof-'))
  const listFile = join(scratch, 'list.json')
  execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'list', `--json=${listFile}`], { cwd: root, stdio: 'ignore', timeout: 600_000 })
  const now = titleLines(JSON.parse(readFileSync(listFile, 'utf8')), root)
  writeFileSync(join(proofDir, `titles-${headSha}.txt`), `${now.join('\n')}\n`)
  const baselineFile = titlesOverride ?? start.titleBases.map((sha) => join(proofDir, `titles-${sha}.txt`)).find((file) => existsSync(file)) ?? join(proofDir, `titles-${prevSha}.txt`)
  if (existsSync(baselineFile)) {
    const before = splitLines(readFileSync(baselineFile, 'utf8')).filter(Boolean)
    const diff = titleDiff(before, now)
    const permitted = diff.removed.filter((line) => allowed.some((part) => line.includes(part)))
    const refused = diff.removed.filter((line) => !permitted.includes(line))
    lines.push(`test titles: ${before.length} -> ${now.length}; ${diff.added} added, ${refused.length} removed, ${permitted.length} removed under --allow-removed`)
    for (const line of refused.slice(0, 15)) problems.push(`test removed: ${line}`)
    if (refused.length > 15) problems.push(`${refused.length - 15} more tests removed`)
  } else {
    problems.push(`no test title baseline at ${baselineFile}; the previous run's cfg-proof saves it`)
  }

  const out = [...lines, problems.length ? `PROBLEMS (${problems.length})` : 'OK: nothing to explain', ...problems.map((line) => `  ${line}`)]
  writeFileSync(join(proofDir, `${headSha}.txt`), `${out.join('\n')}\n`)
  console.log(out.join('\n'))
  return problems.length ? 1 : 0
}

if (import.meta.main) process.exit(main(process.argv))
