import { createReadStream } from 'node:fs'
import { Readable, type Writable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import { create, extract, list, type ReadEntry } from 'tar'
import { claimGitBackupCase, gitBackupOutsideGit, normalizedGitBackupEntryPath, type GitBackupCaseFold } from '../src/domain/gitBackupPaths'
import { gitBackupReservedStems, gitBackupReservedTrailing } from './gitRepoTarReservedNames.generated'

/** One entry of a backup archive: its raw header path and node-tar's type name. */
export type GitRepoTarEntry = { path: string; type: ReadEntry['type'] }

/**
 * R13: a vault `.git` backup is written, listed and unpacked in-process (node-tar), not with the
 * system `tar`, so a backup needs no system tool on any platform (WN22). The archive stays plain
 * ustar with pax only for long paths, the shape the one Swift reader (GitBackupTar) unpacks.
 * Each step stops when `signal` aborts.
 */
export type GitRepoTar = {
  /**
   * Writes `<root>/.git` as a gzipped tar into `output`, entries named `.git/…`. The caller opens
   * `output` (`openExclusiveOwnerWriteStream`), so it knows the file is one it created (SEC-R5).
   */
  create(root: string, output: Writable, signal?: AbortSignal): Promise<void>
  /** Every entry of the gzipped tar at `tgzPath`, in archive order. */
  list(tgzPath: string, signal?: AbortSignal): Promise<GitRepoTarEntry[]>
  /** Unpacks the gzipped tar at `tgzPath` into `destination`; an entry it refuses fails it, once the rest is written. */
  extract(tgzPath: string, destination: string, signal?: AbortSignal): Promise<void>
}

/** The archive file as a web stream tar 8 reads; the abort signal errors the stream, which fails the read. */
function archiveInput(tgzPath: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
  return Readable.toWeb(createReadStream(tgzPath, { signal })) as ReadableStream<Uint8Array>
}

export const gitRepoTar: GitRepoTar = {
  async create(root, output, signal) {
    // portable: no uid, gid, user or group names, and a zero gzip mtime.
    // An exclusive owner stream fsyncs the archive and its parent before finish, so this resolves only then.
    // tar 8 returns a web stream; Readable.fromWeb makes it a node stream, which the abort signal destroys.
    const archive = create({ cwd: root, gzip: true, portable: true, strict: true }, ['.git'])
    await pipeline(Readable.fromWeb(archive as WebReadableStream<Uint8Array>), output, { signal })
  },
  async list(tgzPath, signal) {
    const entries: GitRepoTarEntry[] = []
    await list({ input: archiveInput(tgzPath, signal), strict: true, onEntry: (entry) => { entries.push({ path: entry.path, type: entry.type }) } })
    return entries
  },
  async extract(tgzPath, destination, signal) {
    // Not strict: a refused entry is skipped and the unpack
    // runs to its end, so no write is still landing when the failure is thrown.
    const refused: string[] = []
    await extract({ input: archiveInput(tgzPath, signal), cwd: destination, preserveOwner: false, onwarn: (code, message) => { refused.push(`${code}: ${message}`) } })
    if (refused.length > 0) throw new Error(refused.join('; '))
  },
}

const unpackedEntryTypes: ReadonlySet<string> = new Set(['File', 'OldFile', 'Directory'])
/** Windows device-name stems and a trailing dot or space, generated from reserved-names.json. */
const reservedStems = new Set<string>(gitBackupReservedStems)
const reservedTrailing = new Set<string>(gitBackupReservedTrailing)

/**
 * Why a backup's entry list is refused, or null: an entry outside `.git` or with `..` or a NUL,
 * any symbolic link (whatever it points at), a type other than file or directory, a component Windows reserves (a device name
 * stem, a trailing dot or space, from the generated reserved-name list), or two paths that
 * differ only by case. The outside-`.git` and case-collision decisions are gitBackupPaths.ts
 * (RULE-1); Swift calls that same bundle. Both run shared/contracts/hostile-backups/cases.json.
 */
export function gitRepoTarEntriesRefusal(entries: readonly GitRepoTarEntry[]): string | null {
  if (entries.length === 0) return 'Archive is empty.'
  const folded: GitBackupCaseFold = new Map()
  for (const entry of entries) {
    const outside = gitBackupOutsideGit(entry.path)
    if (outside) return `Archive contains a path outside .git: ${outside.path}`
    const path = normalizedGitBackupEntryPath(entry.path)
    if (entry.type === 'SymbolicLink') return `Archive contains a symbolic link: ${path}`
    if (!unpackedEntryTypes.has(entry.type)) return `Archive contains an entry that is not a file or folder: ${path}`
    const reserved = path.split('/').find((part) => reservedStems.has((part.split('.')[0] ?? '').toLowerCase()) || reservedTrailing.has(part.charAt(part.length - 1)))
    if (reserved !== undefined) return `Archive contains a name Windows reserves: ${path}`
    const collision = claimGitBackupCase(path, folded)
    if (collision) return `Archive contains two paths that differ only by case: ${collision.seen} and ${collision.other}`
  }
  return null
}
