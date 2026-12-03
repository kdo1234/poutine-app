import { readFileSync, statSync } from 'node:fs'
import { readRawSetting } from '../src/domain/settings/readSetting'
import { isAbsolute, join, relative } from 'node:path'
import { appendLineSync, ensureDirectoryInsideVault } from './atomicWrite'
import { defaultGitHistoryPageLimit, type GitHistoryPage, type GitHistoryPageRequest, type ObjectGitResult, type ObjectGitVersion } from '../src/platform/gitPlatformTypes'
import { gitTime, gitTimeIso } from '../src/domain/gitAndOsTime'
import { historyVersionText, type ObjectGitFailureReason } from '../src/domain/objectHistoryRestore'
import { markdownTextLines } from '../src/domain/markdownLineEndings'
import { isChatMetadataFilePath } from '../src/domain/objectStorage'

// CANONICAL vault .gitignore — derived from shared/vault-git-exclusions.json by
// electron/vaultGitExclusions.ts. PoutineGitCore's VaultGitignore.generated.swift is generated
// from that same function (npm run gitignore:generate, CI-checked via gitignore:check).
// Directory roots are anchored at the vault root and every letter is spelled in both cases.
// If the platforms ever wrote different .gitignore content, the first sync between them would
// hit a .gitignore add/add conflict that rejects the whole bundle.
//
// CANONICAL vault git-exclusion list — the same JSON, consumed by every platform
// (PoutineGitExclusions.defaultExcludedPaths is generated from it via npm run exclusions:generate,
// CI-checked via exclusions:check). Divergence would make one platform commit a file the other
// excludes → conflict on the next sync.
import { isVaultGitExcludedPath, vaultGitignoreContent } from './vaultGitExclusions'
import { relativePathLeavesRoot } from './vaultRelativePath'

// SINGLE-SOURCED commit-message format (shared/commit-message-format.json): the Swift side
// (PoutineGitCore CommitMessageFormat, generated from the same file via npm run commitmsg:generate)
// assembles identically, and the shared golden fixtures (shared/commit-message-fixtures.json) are
// asserted by both platforms' tests, so a commit reads byte-identically whichever device wrote it.
import commitMessageFormat from '../shared/commit-message-format.json' with { type: 'json' }
import { asciiIdPart } from '../src/domain/ids'
import { defaultCommandTimeoutMs, type GitCallOptions } from './commandRunner'
import { slashPath } from '../src/domain/vaultPathIdentity'
import { boundedCache } from '../src/domain/boundedCache'
import { nowDate } from '../src/domain/dateKeys'

export const workspaceGitIgnoreContent = vaultGitignoreContent

/** The line in a shared vault's own `.git/info/exclude` that keeps `chat/` out of git (docs/shared-vaults-design.md "Chats"). */
const chatExcludeLine = '/chat/'
const chatExcludeCache = boundedCache<string, { mtimeMs: number; size: number; kept: boolean }>(200)

function chatExcludePath(root: string) {
  return join(root, '.git', 'info', 'exclude')
}

function excludeHoldsChatLine(text: string) {
  return text.split(/\r?\n/u).some((line) => line.trim() === chatExcludeLine)
}

/** Whether this vault keeps chats off git: its `.git/info/exclude` holds the line. Cached per root by the file's mtime and size. */
export function isChatKeptLocal(root: string): boolean {
  const path = chatExcludePath(root)
  const stats = statSync(path, { throwIfNoEntry: false })
  if (!stats) {
    chatExcludeCache.invalidate(root)
    return false
  }
  const cached = chatExcludeCache.get(root)
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) return cached.kept
  const kept = excludeHoldsChatLine(readFileSync(path, 'utf8'))
  chatExcludeCache.set(root, { mtimeMs: stats.mtimeMs, size: stats.size, kept })
  return kept
}

/** Adds the chat line to the repo's own exclude file when it is missing; false when the vault has no repository yet (it is applied at the next boot). */
export function keepChatsLocal(root: string): boolean {
  if (!statSync(join(root, '.git'), { throwIfNoEntry: false })) return false
  ensureDirectoryInsideVault(root, '.git/info')
  const path = chatExcludePath(root)
  const current = statSync(path, { throwIfNoEntry: false }) ? readFileSync(path, 'utf8') : ''
  if (!excludeHoldsChatLine(current)) appendLineSync(path, `${chatExcludeLine}\n`)
  return true
}

export function committableRelativePath(root: string, path: string) {
  const relativePath = relative(root, isAbsolute(path) ? path : join(root, path))
  if (!relativePath || relativePathLeavesRoot(relativePath)) return ''
  // A shared vault keeps chats on the device that started them: not committable here.
  if ((relativePath === 'chat' || relativePath.startsWith('chat/') || relativePath.startsWith('chat\\')) && isChatKeptLocal(root)) return ''
  // SY4: one tracked-path policy. Every path shared/vault-git-exclusions.json does not exclude is
  // tracked, hidden files and every file type included (vaultGitExclusions.ts owns the rule).
  if (isVaultGitExcludedPath(relativePath)) return ''
  // Git paths use '/', including on Windows where path.relative uses '\'.
  return slashPath(relativePath)
}

export function gitHistoryRelativePath(root: string, path: string) {
  const relativePath = committableRelativePath(root, path)
  if (!relativePath) return ''
  return slashPath(relativePath)
}

export type { GitHistoryPage, GitHistoryPageRequest }
const vaultGitHistoryFormat = '%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%s'
const objectGitHistoryFormat = '%x1e%H%x1f%h%x1f%ct%x1f%s'

function gitHistoryPageLimit(request: GitHistoryPageRequest = {}) {
  return Math.max(1, request.limit ?? defaultGitHistoryPageLimit)
}

export function vaultGitHistoryLogArgs(request: GitHistoryPageRequest = {}) {
  const limit = gitHistoryPageLimit(request)
  return ['log', ...(request.cursor ? [] : [`--max-count=${limit + 1}`]), '--date-order', `--format=${vaultGitHistoryFormat}`, '--name-status']
}

export function objectGitHistoryLogArgs(relativePath: string, request: GitHistoryPageRequest = {}) {
  const limit = gitHistoryPageLimit(request)
  return ['log', '--follow', '--name-status', ...(request.cursor ? [] : [`--max-count=${limit + 1}`]), `--format=${objectGitHistoryFormat}`, '--', relativePath]
}

export type ObjectGitHistoryLogEntry = {
  revision: string
  shortRevision: string
  committedAt: string
  subject: string
  /** The file's path in this revision (before a rename, its old path). */
  relativePath: string
  /** This commit deleted the file: it has no version (FR83). */
  deleted?: true
}

/**
 * One file's `git log --follow --name-status` (objectGitHistoryLogArgs), newest first: each
 * commit with the file's path in that revision — `--follow` lists every commit from before a
 * rename, when the file lived at the rename's old path — and `deleted` for a commit that
 * removed it (FR83).
 */
export function parseObjectGitHistory(output: string, currentRelativePath: string): ObjectGitHistoryLogEntry[] {
  const entries: ObjectGitHistoryLogEntry[] = []
  let pathInOlder = currentRelativePath
  for (const block of output.split('\x1e')) {
    const [header = '', ...statusLines] = markdownTextLines(block)
    const [revision = '', shortRevision = '', committedAtSeconds = '', subject = ''] = header.split('\x1f')
    if (!revision.trim()) continue
    let relativePath = pathInOlder
    let deleted = false
    for (const line of statusLines) {
      const [status = '', ...paths] = line.trim().split('\t')
      if (!status || paths.length === 0) continue
      if (/^[RC]/u.test(status) && paths.length >= 2) {
        relativePath = paths[1] ?? relativePath
        if (status.startsWith('R')) pathInOlder = paths[0] ?? pathInOlder
      } else {
        relativePath = paths[0] ?? relativePath
        deleted = status.startsWith('D')
      }
    }
    entries.push({
      revision: revision.trim(),
      shortRevision,
      committedAt: gitTimeIso(gitTime(Number(committedAtSeconds))),
      subject,
      relativePath,
      ...(deleted ? { deleted: true as const } : {}),
    })
  }
  return entries
}

/** A vault `git log` from `vaultGitHistoryLogArgs`: each commit, in log order, with its name-status files. */
export function parseVaultGitHistory(raw: string) {
  return raw
    .split('\x1e')
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const [header = '', ...fileLines] = markdownTextLines(block)
      const [revision = '', shortRevision = '', committedAtSeconds = '', author = '', subject = ''] = header.split('\x1f')
      return {
        revision,
        shortRevision,
        committedAt: gitTimeIso(gitTime(Number(committedAtSeconds))),
        author,
        subject,
        changedFiles: fileLines
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const [status = '', path = ''] = line.split(/\s+/, 2)
            return { status, path }
          })
          .filter((item) => item.path),
      }
    })
    .filter((entry) => entry.revision)
}

type RunGit = (root: string, args: string[], options?: GitCallOptions) => Promise<{ code: number; stdout: string; stderr: string }>
type RunGitBytes = (root: string, args: string[]) => Promise<{ code: number; stdout: Buffer; stderr: string }>

/**
 * One version of a file from its history, read at the path it had in that revision (a
 * revision from before a rename is read by its old path). A revision outside the file's
 * history, the commit that deleted it, or a path the revision does not have is an error
 * with its reason — never empty content (FR83). A binary file's version is never decoded:
 * it answers its size and its exact bytes (`bytes`, kept in main for a restore).
 */
export async function readObjectGitVersion(git: { text: RunGit; bytes: RunGitBytes }, root: string, relativePath: string, revision: string): Promise<{ ok: true; content: string } | { ok: true; binary: { byteCount: number }; bytes: Buffer } | { ok: false; reason: ObjectGitFailureReason; revision?: string; path?: string }> {
  const log = await git.text(root, ['log', '--follow', '--name-status', `--format=${objectGitHistoryFormat}`, '--', relativePath])
  if (log.code !== 0) return { ok: false, reason: 'history-failed' }
  const entry = parseObjectGitHistory(log.stdout, relativePath).find((candidate) => candidate.revision === revision)
  if (!entry) return { ok: false, reason: 'not-in-history', revision }
  if (entry.deleted) return { ok: false, reason: 'deleted-revision' }
  const version = await git.bytes(root, ['show', `${entry.revision}:${entry.relativePath}`])
  if (version.code === 0) {
    // A binary file is never decoded: a restore would write the decoded text over its bytes.
    const content = historyVersionText(version.stdout)
    return content === null ? { ok: true, binary: { byteCount: version.stdout.byteLength }, bytes: version.stdout } : { ok: true, content }
  }
  const stderr = version.stderr.trim() || version.stdout.toString('utf8').trim()
  if (gitStderrFailure(stderr) === 'path-not-in-revision') return { ok: false, reason: 'path-not-in-revision', path: entry.relativePath, revision }
  return { ok: false, reason: 'version-unreadable' }
}

/** A version as the renderer gets it: a binary file's bytes stay in main, only its size goes out. */
export function objectGitVersionAnswer(version: Awaited<ReturnType<typeof readObjectGitVersion>>): ObjectGitResult<ObjectGitVersion> {
  return version.ok && 'binary' in version ? { ok: true, binary: version.binary } : version
}

export function gitHistoryPageFromEntries<TEntry extends { revision: string }>(entries: TEntry[], request: GitHistoryPageRequest = {}): GitHistoryPage<TEntry> {
  const limit = gitHistoryPageLimit(request)
  const startIndex = request.cursor
    ? entries.findIndex((entry) => entry.revision === request.cursor) + 1 || entries.length
    : 0
  const sourceEntries = entries.slice(startIndex)
  const pageEntries = sourceEntries.slice(0, limit)
  const hasMore = sourceEntries.length > pageEntries.length
  return {
    entries: pageEntries,
    hasMore,
    nextCursor: hasMore ? pageEntries.at(-1)?.revision : undefined,
  }
}

export function parseGitStatusPath(line: string) {
  const value = line.slice(3).trim()
  const renamedPath = value.split(' -> ').at(-1) ?? value
  return renamedPath.replace(/^"|"$/g, '')
}

export function isCommittableGitStatusPath(path: string) {
  return path !== '' && !isVaultGitExcludedPath(path)
}

export function dirtyCommittablePathsFromStatus(statusOutput: string) {
  return markdownTextLines(statusOutput)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .map(parseGitStatusPath)
    .filter(isCommittableGitStatusPath)
}

/**
 * Paths from `git status --porcelain -z` (NUL-separated, unquoted). A rename's second
 * field is the new path. Ordinary porcelain quotes paths git considers unusual, and a
 * quoted line does not match the path a pending merge holds.
 */
export function dirtyCommittablePathsFromStatusZ(statusOutput: string) {
  return committableStatusEntriesZ(statusOutput).map((entry) => entry.path)
}

/** The committable `git status --porcelain -z` entries: the two-letter status and the path. */
function committableStatusEntriesZ(statusOutput: string): Array<{ status: string; path: string }> {
  const entries: Array<{ status: string; path: string }> = []
  const fields = statusOutput.split('\0')
  for (let index = 0; index < fields.length; index += 1) {
    const entry = fields[index]
    if (!entry || entry.length < 4) continue
    const status = entry.slice(0, 2)
    const renamed = status.includes('R') || status.includes('C')
    const path = renamed ? fields[index + 1] ?? '' : entry.slice(3)
    if (renamed) index += 1
    if (path && isCommittableGitStatusPath(path)) entries.push({ status, path })
  }
  return entries
}

/** Tracked paths whose file is gone from the worktree and not yet staged as deleted (` D`). */
export function worktreeDeletedPathsFromStatusZ(statusOutput: string) {
  return committableStatusEntriesZ(statusOutput).filter((entry) => entry.status[1] === 'D').map((entry) => entry.path)
}

export function chatJsonDirtyPathsFromStatus(statusOutput: string) {
  return dirtyCommittablePathsFromStatus(statusOutput)
    .filter((path) => isChatMetadataFilePath(path) && slashPath(path).startsWith('chat/'))
}

export function chatJsonDirtyPathsFromStatusZ(statusOutput: string) {
  return dirtyCommittablePathsFromStatusZ(statusOutput)
    .filter((path) => isChatMetadataFilePath(path) && slashPath(path).startsWith('chat/'))
}

export function changedPathsFromGitNameOnly(output: string) {
  return markdownTextLines(output)
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * The one reader of git's stderr (git prints no code, only text): the failures callers branch on.
 * `no-commits`: a log or show of HEAD in a repository with no commit yet; `path-not-in-revision`:
 * a git show of a path that the revision does not have.
 */
export function gitStderrFailure(output: string): 'no-commits' | 'path-not-in-revision' | null {
  if (/does not have any commits yet|bad default revision 'HEAD'|ambiguous argument 'HEAD'/i.test(output)) return 'no-commits'
  if (/path ['"].+['"] exists on disk, but not in ['"]?[a-f0-9]{7,40}['"]?|path ['"].+['"] does not exist in ['"]?[a-f0-9]{7,40}['"]?/i.test(output)) return 'path-not-in-revision'
  return null
}

export function workspaceAutocommitSummary(paths: string[]) {
  const uniquePaths = [...new Set(paths.filter(Boolean))]
  return uniquePaths.length === 1 ? uniquePaths[0] : `${uniquePaths.length} files`
}

export type WorkspaceGitCommitIdentity = {
  name: string
  email: string
  deviceId: string
  deviceName: string
}

export function workspaceGitCommitIdentityFromSettings(settings: Record<string, unknown> | undefined): WorkspaceGitCommitIdentity {
  const stored = readRawSetting(settings, 'bluetoothDeviceIdentity')
  const identity = stored && typeof stored === 'object' && !Array.isArray(stored)
    ? stored as Record<string, unknown>
    : {}
  const rawDeviceId = typeof identity.deviceId === 'string' ? identity.deviceId.trim() : ''
  const rawDeviceName = typeof identity.deviceName === 'string' ? identity.deviceName.trim() : ''
  if (!rawDeviceId) return { name: 'Poutine', email: 'poutine@local', deviceId: 'user', deviceName: '' }
  const sanitizedDeviceId = sanitizeGitIdentityDeviceId(rawDeviceId)
  // CONTRACT: the `Poutine <id>` author name and `<id>@poutine.local` email convention is
  // mirrored in Swift (MobileVaultBootstrap identity + sanitizeGitIdentityDeviceId in
  // BluetoothSyncProtocol.swift). Keep both in sync so commit authorship matches across devices.
  return {
    name: rawDeviceName ? `Poutine ${rawDeviceName}` : `Poutine ${rawDeviceId}`,
    email: `${sanitizedDeviceId}@poutine.local`,
    deviceId: sanitizedDeviceId,
    deviceName: rawDeviceName,
  }
}

/** The `<os>` field of a save commit's subject for the desktop this process runs on. */
export function commitOsName(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'windows'
  if (platform === 'linux') return 'linux'
  return 'macos'
}

export function poutineGitCommitMessage(osName: string, identity: Pick<WorkspaceGitCommitIdentity, 'deviceId' | 'deviceName'>, date: Date = nowDate()) {
  const deviceId = identity.deviceId.trim() || 'user'
  const deviceName = identity.deviceName.trim()
  // Empty parts (e.g. no device name) are omitted, so there's never a doubled space. The
  // timestamp is toISOString() (UTC, 3-digit ms), which the Swift commitMessageTimestamp matches.
  return [commitMessageFormat.prefix, osName, deviceName, deviceId, date.toISOString()]
    .filter(Boolean).join(commitMessageFormat.separator)
}

function sanitizeGitIdentityDeviceId(deviceId: string) {
  return asciiIdPart(deviceId, '_', '._%+-') || 'device'
}

/** The time a staging or commit call gets for each of its files, when that is more than any git call gets. */
export const gitMsPerBatchedPath = 250

/**
 * The pathspec arguments and stdin of a git call over `paths` (PF4): never one argv entry per path, so 100k paths fit.
 * Its time limit grows with the paths: a vault's first commit writes an object per file, about 75 ms each on a
 * Windows hard disk, so 10,000 files passed the 5-minute limit and the first save of the vault failed.
 */
export function gitPathspecCall(paths: readonly string[]) {
  const timeoutMs = Math.max(defaultCommandTimeoutMs, paths.length * gitMsPerBatchedPath)
  return { args: ['--pathspec-from-file=-', '--pathspec-file-nul'], options: { input: Buffer.from(paths.map((path) => `${path}\0`).join('')), timeoutMs } }
}

/**
 * The paths of a refused batch that git can still act on, or null when it cannot say. `add`: on disk or
 * in the index. `commit`: those, plus a removal an earlier attempt staged (gone from both).
 */
async function pathsGitKnows(run: RunGit, root: string, paths: readonly string[]): Promise<{ add: string[]; commit: string[] } | null> {
  // Git's own answer: what is in the index, and the untracked files on disk.
  const listed = await run(root, ['ls-files', '-z', '--cached', '--others'])
  const removed = await run(root, ['diff', '--cached', '--no-renames', '--diff-filter=D', '--name-only', '-z'])
  if (listed.code !== 0 || removed.code !== 0) return null
  const present = new Set(listed.stdout.split('\0'))
  const stagedRemovals = new Set(removed.stdout.split('\0'))
  const add = paths.filter((path) => present.has(path))
  const addable = new Set(add)
  return { add, commit: paths.filter((path) => addable.has(path) || stagedRemovals.has(path)) }
}

/**
 * Stages `paths` (`stage` is `add` or `add --all`), then commits exactly those paths when any has a
 * staged change. The path lists go over stdin (PF4). `commitArgs` is everything before the pathspec.
 */
export async function stageAndCommitPaths(
  run: RunGit,
  root: string,
  input: { paths: readonly string[]; stage: string[]; commitArgs: string[] },
): Promise<{ ok: true; committed: boolean } | { ok: false; step: 'stage' | 'commit'; stderr: string }> {
  let paths = input.paths
  const stage = (list: readonly string[]) => {
    const spec = gitPathspecCall(list)
    return run(root, [...input.stage, ...spec.args], spec.options)
  }
  let add = await stage(paths)
  if (add.code !== 0) {
    // Git stages nothing when one path matches nothing: a file deleted before its first commit. Left in,
    // it would fail every retry of the batch, so no other file in it would ever be committed.
    const known = await pathsGitKnows(run, root, paths)
    if (!known || known.add.length === paths.length) return { ok: false, step: 'stage', stderr: add.stderr.trim() || add.stdout.trim() }
    paths = known.commit
    if (paths.length === 0) return { ok: true, committed: false }
    if (known.add.length > 0) {
      add = await stage(known.add)
      if (add.code !== 0) return { ok: false, step: 'stage', stderr: add.stderr.trim() || add.stdout.trim() }
    }
  }
  const pathspec = gitPathspecCall(paths)
  const staged = await run(root, ['diff', '--cached', '--no-renames', '--name-only', '-z'])
  if (staged.code !== 0) return { ok: false, step: 'stage', stderr: staged.stderr.trim() }
  const wanted = new Set(paths)
  if (!staged.stdout.split('\0').some((path) => wanted.has(path))) return { ok: true, committed: false }
  const commit = await run(root, [...input.commitArgs, ...pathspec.args], pathspec.options)
  if (commit.code !== 0) return { ok: false, step: 'commit', stderr: commit.stderr.trim() || commit.stdout.trim() }
  return { ok: true, committed: true }
}
