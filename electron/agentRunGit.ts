/**
 * Git side of sandboxed-agent runs (docs/sandboxed-agents-design.md D6):
 * commit a run's writes as ONE commit, and revert a run conflict-safely.
 * Pure over an injected `git` runner so tests use a real repository; the
 * Electron main process serializes calls with its autocommit queue and the
 * cross-process repo write lock (electron/main.ts wires them).
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { errnoCode } from '../src/domain/errors'
import { agentScratchPrefix, sandboxAgentScratchPrefix } from './agentScratchSweep'
import { logElectronError } from './logger'
import { removePathIfPresentSync, removeTreeSync, writeFileAtomic } from './atomicWrite'
import type { GitCallOptions } from './commandRunner'
import { gitPathspecCall } from './workspaceGit'
import { isGitDirectorySegment } from './vaultPathTrust'
import {
  agentRunRevertCommitMessage,
  agentRunRevertUndoCommitMessage,
  parseAgentRunTrailers,
  parseAgentRunCommitSubject,
  parseAgentRunRevertSubject,
  parseAgentRunRevertTarget,
  type AgentRunClaim,
} from '../src/domain/agentRunCommit'
import type { AgentRunRevertResult } from '../src/platform/agentPlatformTypes'
import { pushToMapList } from '../src/domain/mapList'
import { markdownTextLines } from '../src/domain/markdownLineEndings'
import { slashPath } from '../src/domain/vaultPathIdentity'
import { trimTrailingUrlSlash } from '../src/domain/baseUrl'

export type GitRunner = (root: string, args: string[], options?: GitCallOptions) => Promise<{ code: number; stdout: string; stderr: string }>

type AgentRunChangedFile = { status: string; path: string }

type AgentRunCommitFailure = 'stage-failed' | 'unstage-failed' | 'staged-read-failed' | 'commit-failed'

export type AgentRunCommitResult =
  | { ok: true; revision: string | null; files: AgentRunChangedFile[] }
  | { ok: false; reason: AgentRunCommitFailure }

export type { AgentRunRevertResult }

/** A run this device recorded in its run log (`.poutine/agent-runs.jsonl`, never synced):
 *  its id, its commit and the files it changed when it committed (FR85). */
export type AgentRunRecord = { runId: string; revision: string; files: ReadonlyArray<AgentRunChangedFile> }

type Identity = { name: string; email: string }

function identityArgs(identity: Identity) {
  return ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`]
}

/** Revert answers still carry git's own text. The commit path uses closed codes. */
function gitFailure(result: { stdout: string; stderr: string }, fallback: string) {
  return result.stderr.trim() || result.stdout.trim() || fallback
}

/** `git diff-tree -z --name-status` output → [{status, path}] (no renames). */
function parseNameStatusZ(output: string): AgentRunChangedFile[] {
  const parts = output.split('\0').filter((part) => part !== '')
  const files: AgentRunChangedFile[] = []
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const [status, path] = parts.slice(index, index + 2)
    if (status !== undefined && path !== undefined) files.push({ status: status.trim(), path })
  }
  return files
}

/**
 * Vault-relative, forward slashes, no `..`, no absolute paths, and no leading
 * `:` (git pathspec magic such as `:(glob)**` or `:/`; main's git also runs
 * with GIT_LITERAL_PATHSPECS, SEC-6).
 */
export function normalizeAgentRunPath(path: string): string | null {
  const normalized = trimTrailingUrlSlash(slashPath(path).replace(/^\.\/+/, ''))
  if (!normalized || normalized.startsWith('/') || normalized.startsWith(':') || /^[A-Za-z]:/.test(normalized)) return null
  if (/[\r\n\0]/.test(normalized)) return null
  if (normalized.split('/').some((part) => part === '..' || part === '.' || part === '' || isGitDirectorySegment(part))) return null
  return normalized
}

async function blobAt(runGit: GitRunner, root: string, revision: string | null, path: string): Promise<string | null> {
  if (!revision) return null
  const result = await runGit(root, ['rev-parse', '--verify', '-q', `${revision}:${path}`])
  return result.code === 0 ? result.stdout.trim() : null
}

/** The git blob id of `content` (text as UTF-8), as `git hash-object` gives it with no attribute filters. */
export function gitBlobId(content: string | Uint8Array) {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content)
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

/**
 * The blob of vault file `path` as the run commit will hold it (null: missing; undefined: a folder
 * or unreadable). The bytes are read synchronously: called inside a write-queue job, they are what
 * that job left, no later job has run. They are then hashed as git hashes that path
 * (`blobIdAsGitHashes`), so the vault's own eol settings (`core.autocrlf`, `core.eol` in its
 * .git/config) give the same id `git add` gives, not a raw-bytes id the revert would take for an
 * edit. Main's git reads attributes from no file (GIT_ATTR_SOURCE is the empty tree, SEC-6), so a
 * working-tree .gitattributes changes neither id.
 */
export function fileBlobNow(runGit: GitRunner, root: string, path: string): Promise<string> | null | undefined {
  const absolute = join(root, path)
  let bytes: Buffer
  try {
    const stat = statSync(absolute, { throwIfNoEntry: false })
    if (!stat) return null
    if (!stat.isFile()) return undefined
    bytes = readFileSync(absolute)
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') logElectronError('agent_run.blob_unreadable', error)
    return undefined
  }
  return blobIdAsGitHashes(runGit, root, path, bytes)
}

/**
 * The blob id `git add` gives `bytes` at vault path `path`: `git hash-object --path`, which applies
 * the attribute filters for that path, over a copy in a private scratch folder (removed after; the
 * startup sweep takes one a crash left). When git can't hash it, the raw-bytes id: a mismatch then
 * makes a revert refuse the file, the safe direction.
 */
async function blobIdAsGitHashes(runGit: GitRunner, root: string, path: string, bytes: Uint8Array): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), agentScratchPrefix(sandboxAgentScratchPrefix)))
  try {
    const copy = join(scratch, 'blob')
    await writeFileAtomic(copy, Buffer.from(bytes), { fsync: false })
    const hashed = await runGit(root, ['hash-object', `--path=${path}`, '--', copy])
    const id = hashed.stdout.trim()
    return hashed.code === 0 && /^[0-9a-f]{40,64}$/u.test(id) ? id : gitBlobId(bytes)
  } finally {
    removeTreeSync(scratch)
  }
}

async function workingTreeBlob(runGit: GitRunner, root: string, path: string): Promise<string | null> {
  if (!existsSync(join(root, path))) return null
  const result = await runGit(root, ['hash-object', '--', path])
  return result.code === 0 ? result.stdout.trim() : null
}

async function filesUnder(runGit: GitRunner, root: string, revision: string | null, path: string): Promise<string[]> {
  if (!revision) return []
  const result = await runGit(root, ['ls-tree', '-r', '-z', '--name-only', revision, '--', path])
  return result.code === 0 ? result.stdout.split('\0').filter(Boolean) : []
}

/**
 * The files a run changed: every file under each claimed path whose content
 * at `revision` differs from the path's base (a LAN sync may have committed
 * some of them mid-run under its own commit — they still count). Sorted.
 */
async function runFileChanges(runGit: GitRunner, root: string, claims: readonly AgentRunClaim[], revision: string): Promise<Array<AgentRunChangedFile & { base: string | null; before: string | null; after: string | null }>> {
  const changes = new Map<string, AgentRunChangedFile & { base: string | null; before: string | null; after: string | null }>()
  for (const claim of claims) {
    const files = new Set([...await filesUnder(runGit, root, claim.base, claim.path), ...await filesUnder(runGit, root, revision, claim.path)])
    for (const file of files) {
      if (changes.has(file)) continue
      const before = await blobAt(runGit, root, claim.base, file)
      const after = await blobAt(runGit, root, revision, file)
      if (before === after) continue
      changes.set(file, { path: file, status: before === null ? 'A' : after === null ? 'D' : 'M', base: claim.base, before, after })
    }
  }
  return [...changes.values()].sort((left, right) => left.path.localeCompare(right.path))
}

function normalizedClaims(claims: readonly AgentRunClaim[]): AgentRunClaim[] {
  const byPath = new Map<string, AgentRunClaim>()
  for (const claim of claims) {
    const path = normalizeAgentRunPath(claim.path)
    const base = claim.base && /^[a-f0-9]{7,64}$/i.test(claim.base) ? claim.base : null
    if (path && !byPath.has(path)) byPath.set(path, { path, base })
  }
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path))
}

/**
 * Commits a run's claimed paths (files or directories; created, changed or
 * deleted) as ONE commit with `message` (which carries each path's base).
 * Other dirty files are left alone. If a LAN sync already committed some or
 * all of the run's content mid-run, the run commit still records the run
 * (empty when a sync took everything) so it stays revertable. Nothing changed
 * since the bases → no commit (`revision: null`).
 */
export async function commitAgentRunPaths(input: {
  runGit: GitRunner
  root: string
  claims: readonly AgentRunClaim[]
  message: string
  identity: Identity
}): Promise<AgentRunCommitResult> {
  const { runGit, root } = input
  const claims = normalizedClaims(input.claims)
  if (claims.length === 0) return { ok: true, revision: null, files: [] }
  const paths = claims.map((claim) => claim.path)
  const present = paths.filter((path) => existsSync(join(root, path)))
  const missing = paths.filter((path) => !present.includes(path))
  if (present.length > 0) {
    const pathspec = gitPathspecCall(present)
    const add = await runGit(root, ['add', '-A', ...pathspec.args], pathspec.options)
    if (add.code !== 0) return { ok: false, reason: 'stage-failed' }
  }
  if (missing.length > 0) {
    const pathspec = gitPathspecCall(missing)
    const remove = await runGit(root, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', ...pathspec.args], pathspec.options)
    if (remove.code !== 0) return { ok: false, reason: 'unstage-failed' }
  }
  // `git diff` takes no pathspec file: read every staged path and keep the run's own.
  const staged = await runGit(root, ['diff', '--cached', '--no-renames', '--name-only', '-z'])
  if (staged.code !== 0) return { ok: false, reason: 'staged-read-failed' }
  const stagedPaths = staged.stdout.split('\0').filter((path) => path && paths.some((claimed) => path === claimed || path.startsWith(`${claimed}/`)))
  if (stagedPaths.length === 0) {
    // Nothing left to stage: either the run changed nothing, or a sync
    // already committed its content (then record the run anyway).
    const head = await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD'])
    if (head.code !== 0 || (await runFileChanges(runGit, root, claims, head.stdout.trim())).length === 0) {
      return { ok: true, revision: null, files: [] }
    }
  }
  const [subject = '', ...bodyLines] = markdownTextLines(input.message)
  const body = bodyLines.join('\n').trim()
  const pathspec = gitPathspecCall(stagedPaths)
  const commit = await runGit(root, [
    ...identityArgs(input.identity), 'commit', '-q', '--no-verify', '-m', subject, ...(body ? ['-m', body] : []),
    ...(stagedPaths.length > 0 ? pathspec.args : ['--allow-empty']),
  ], stagedPaths.length > 0 ? pathspec.options : undefined)
  if (commit.code !== 0) return { ok: false, reason: 'commit-failed' }
  const head = await runGit(root, ['rev-parse', 'HEAD'])
  const revision = head.stdout.trim()
  const files = await runFileChanges(runGit, root, claims, revision)
  return { ok: true, revision, files: files.map(({ status, path }) => ({ status, path })) }
}

/**
 * Restores every file an agent run changed to its content before the run
 * (byte-identical, via git; from each path's recorded base), removes files the
 * run created, and records that as one `revert: agent run <id>` commit.
 * Only a run this device recorded (`recordedRuns`: its run id AND its commit)
 * is reverted, and only paths that run changed: the commit's own diff-tree, or
 * the files the run log recorded for it when it committed (a LAN sync can commit
 * some of a run's files under its own commit). A path the trailers name beyond
 * those is never touched, and a file is removed only when the run created it.
 * A commit whose subject merely looks like an agent run (from sync, a peer, a
 * coding-agent CLI or by hand) is refused (FR85).
 * A `revert: agent run <id>` commit of a recorded run is undone the same way:
 * every file it changed goes back to its content before the revert, as one
 * `restore: agent run <id>` commit (FR86).
 * Conflict-safe: if any of those files changed after the commit (a later commit
 * or an uncommitted edit), nothing is touched and the conflicting paths are
 * returned. `dryRun` reports the files, what happens to each, and the author.
 */
export async function revertAgentRunCommit(input: {
  runGit: GitRunner
  root: string
  revision: string
  identity: Identity
  /** The runs this device's run log recorded (only these can be reverted). */
  recordedRuns: readonly AgentRunRecord[]
  /** Only check (run commit + conflicts); change nothing. */
  dryRun?: boolean
}): Promise<AgentRunRevertResult> {
  const { runGit, root } = input
  if (!/^[a-f0-9]{7,40}$/i.test(input.revision)) {
    return { ok: false, code: 'not-agent-run', reason: 'Not an agent run commit.' }
  }
  const resolved = await runGit(root, ['rev-parse', '--verify', '-q', `${input.revision}^{commit}`])
  if (resolved.code !== 0) return { ok: false, code: 'not-agent-run', reason: 'That commit is not in this vault\'s history.' }
  const revision = resolved.stdout.trim()
  const message = await runGit(root, ['log', '-1', '--format=%an%n%s%n%b', revision])
  const [author = '', subjectLine = '', ...bodyLines] = markdownTextLines(message.stdout)
  const body = bodyLines.join('\n')
  const run = parseAgentRunCommitSubject(subjectLine)
  const revert = run ? null : parseAgentRunRevertSubject(subjectLine)
  if (!run && !revert) return { ok: false, code: 'not-agent-run', reason: 'That commit is not an agent run.' }
  const runId = run?.runId ?? revert!.runId
  const runRevision = run ? revision : parseAgentRunRevertTarget(body)
  const record = input.recordedRuns.find((candidate) => candidate.runId === runId && candidate.revision === runRevision)
  if (!record) {
    return { ok: false, code: 'not-recorded', reason: 'This device did not record that agent run, or it is older than the newest 2,000 runs the run log keeps, so it can\'t be reverted here. Only runs in this device\'s run log can be reverted.' }
  }

  const parent = await runGit(root, ['rev-parse', '--verify', '-q', `${revision}^`])
  const tree = await runGit(root, ['diff-tree', '-z', '--no-commit-id', '-r', '--no-renames', '--root', '--name-status', revision])
  if (tree.code !== 0) return { ok: false, code: 'git', reason: gitFailure(tree, 'Unable to read the run\'s changes.') }
  const committed = parseNameStatusZ(tree.stdout)
  const parentRevision = parent.code === 0 ? parent.stdout.trim() : null
  const trailers = revert ? { claims: [], writes: new Map<string, string | null>() } : parseAgentRunTrailers(body)
  let claims = normalizedClaims(trailers.claims)
  if (claims.length === 0) claims = committed.map((file) => ({ path: file.path, base: parentRevision }))
  // The paths this commit may touch, with the status that allows removing a file (created here).
  const allowed = new Map<string, string>([...(revert ? [] : record.files), ...committed].map((file) => [file.path, file.status.trim()]))
  const changes = (await runFileChanges(runGit, root, claims, revision))
    .filter((change) => allowed.has(change.path) && (change.before !== null || allowed.get(change.path)!.startsWith('A')))
  if (changes.length === 0) return { ok: false, code: 'git', reason: revert ? 'The revert changed no files.' : 'The run changed no files.' }

  // FR87: a file the user edited while the run held it is in the run commit with the user's
  // text (the agent's own write was a different blob); reverting it would drop that typing.
  const writtenByAgent = trailers.writes
  const conflicts: string[] = []
  let allBefore = true
  for (const change of changes) {
    const now = await workingTreeBlob(runGit, root, change.path)
    if (now !== change.before) allBefore = false
    const editedDuringRun = writtenByAgent.has(change.path) && writtenByAgent.get(change.path) !== change.after
    if (editedDuringRun || change.after !== now) conflicts.push(change.path)
  }
  // FR88: every file already holds its text from before the commit (it was reverted, or undone by hand).
  if (allBefore) {
    return { ok: false, code: 'already-reverted', reason: revert ? 'Already undone: every file this revert changed is back to its text from before the revert.' : 'Already reverted: every file this run changed has its text from before the run.' }
  }
  if (conflicts.length > 0) {
    return {
      ok: false,
      code: 'conflict',
      conflicts,
      reason: `Not reverted: ${conflicts.length === 1 ? `a file this ${revert ? 'revert' : 'run'} changed was` : `${conflicts.length} files this ${revert ? 'revert' : 'run'} changed were`} edited during or after it (${conflicts.slice(0, 5).join(', ')}${conflicts.length > 5 ? ', …' : ''}). Nothing was changed.`,
    }
  }
  const paths = changes.map((change) => change.path)
  if (input.dryRun) {
    return { ok: true, revision: '', runId, files: paths, author, undo: Boolean(revert), changes: changes.map(({ path, status }) => ({ path, status })) }
  }

  const restoreByBase = new Map<string, string[]>()
  const remove: string[] = []
  for (const change of changes) {
    if (change.before && change.base) pushToMapList(restoreByBase, change.base, change.path)
    else remove.push(change.path)
  }
  for (const [base, files] of restoreByBase) {
    const pathspec = gitPathspecCall(files)
    const checkout = await runGit(root, ['checkout', base, ...pathspec.args], pathspec.options)
    if (checkout.code !== 0) return { ok: false, code: 'git', reason: gitFailure(checkout, 'Unable to restore the files.') }
  }
  if (remove.length > 0) {
    const pathspec = gitPathspecCall(remove)
    const rm = await runGit(root, ['rm', '-q', '-f', '--ignore-unmatch', ...pathspec.args], pathspec.options)
    if (rm.code !== 0) return { ok: false, code: 'git', reason: gitFailure(rm, 'Unable to remove the files the run created.') }
    for (const path of remove) removePathIfPresentSync(join(root, path))
  }
  const [commitSubject = '', ...commitBody] = markdownTextLines((revert ? agentRunRevertUndoCommitMessage(runId, revision) : agentRunRevertCommitMessage(runId, revision)))
  const pathspec = gitPathspecCall(paths)
  const commit = await runGit(root, [
    ...identityArgs(input.identity), 'commit', '-q', '--no-verify', '-m', commitSubject, '-m', commitBody.join('\n').trim(), ...pathspec.args,
  ], pathspec.options)
  if (commit.code !== 0) return { ok: false, code: 'git', reason: gitFailure(commit, 'Unable to commit the revert.') }
  const head = await runGit(root, ['rev-parse', 'HEAD'])
  return { ok: true, revision: head.stdout.trim(), runId, files: paths, undo: Boolean(revert) }
}
