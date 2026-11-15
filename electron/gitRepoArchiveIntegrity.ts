import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { errnoCode, errorMessage } from '../src/domain/errors.ts'
import { currentVaultFormat } from '../src/domain/vaultFormat'
import { writeFileAtomic } from './atomicWrite'
import { logElectronError } from './logger'
import { markdownTextLines } from '../src/domain/markdownLineEndings'

/**
 * What a vault `.git` backup archive is and whether it is whole (SY8, SY13).
 *
 * - Every archive gets a sidecar `<archive>.json`: the app version and vault format that wrote it,
 *   its HEAD commit and a digest of its refs. A backup of another vault format is refused with
 *   one clear message; nothing is converted (STORE-6). An archive without a sidecar was not
 *   written by this format and is refused the same way.
 * - The refs digest says whether the latest archive already holds the vault's history, so a
 *   restore's safety backup is skipped without reading the archive (it replaces the hand-rolled
 *   tar reader that compared archives with `.git`).
 * - Before tar sees an archive, it is gunzipped through Node's zlib, which checks the gzip CRC and
 *   length (bsdtar does not); after the extract, `git fsck --full --strict` checks every object.
 *   Only then is the extract "verified".
 */

export type GitRepoArchiveSidecar = {
  appVersion: string
  vaultFormat: string
  headCommit: string
  refsDigest: string
}

type RunGit = (root: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>

export function gitRepoArchiveSidecarPath(archivePath: string): string {
  return `${archivePath}.json`
}

/** The HEAD commit and a SHA-256 of HEAD plus every ref (`<oid> <name>` lines, sorted by git). */
export async function gitRepoRefsState(runGit: RunGit, root: string): Promise<{ headCommit: string; refsDigest: string }> {
  const head = await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD'])
  const refs = await runGit(root, ['for-each-ref', '--format=%(objectname) %(refname)'])
  if (refs.code !== 0) throw new Error(refs.stderr.trim() || 'Unable to read the vault history refs.')
  const headCommit = head.code === 0 ? head.stdout.trim() : ''
  const refsDigest = createHash('sha256').update(`HEAD ${headCommit}\n${refs.stdout.trim()}\n`).digest('hex')
  return { headCommit, refsDigest }
}

export async function writeGitRepoArchiveSidecar(archivePath: string, sidecar: GitRepoArchiveSidecar): Promise<void> {
  await writeFileAtomic(gitRepoArchiveSidecarPath(archivePath), `${JSON.stringify(sidecar, null, 2)}\n`)
}

/** The archive's sidecar, or null when it is missing or not one this build reads. */
export async function readGitRepoArchiveSidecar(archivePath: string): Promise<GitRepoArchiveSidecar | null> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(gitRepoArchiveSidecarPath(archivePath), 'utf8'))
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') logElectronError('backup.sidecar_unreadable', error)
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { appVersion, vaultFormat, headCommit, refsDigest } = parsed as Record<string, unknown>
  if (typeof appVersion !== 'string' || typeof vaultFormat !== 'string' || typeof headCommit !== 'string' || typeof refsDigest !== 'string') return null
  return { appVersion, vaultFormat, headCommit, refsDigest }
}

/** Null when this build can restore the archive; otherwise why not, in one sentence. */
export function gitRepoArchiveFormatRefusal(sidecar: GitRepoArchiveSidecar | null): string | null {
  if (!sidecar) return 'This backup has no format marker: it was made by an older Poutine, and this version can’t restore it.'
  if (sidecar.vaultFormat === currentVaultFormat) return null
  return `This backup was made by Poutine ${sidecar.appVersion || 'of another version'} (vault format ${sidecar.vaultFormat}); update or downgrade Poutine to restore it.`
}

/** Gunzips the whole archive through zlib (CRC and length checked), discarding the output. */
export async function verifyArchiveIntegrity(tgzPath: string, signal?: AbortSignal): Promise<void> {
  const sink = new Writable({ write: (_chunk, _encoding, done) => done() })
  try {
    await pipeline(createReadStream(tgzPath), createGunzip(), sink, signal ? { signal } : {})
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`This backup is damaged and was not unpacked (${errorMessage(error)}).`, { cause: error })
  }
}

/** `git fsck --full --strict` over an extracted, sanitized `.git` (SEC-6 ran first). */
export async function verifyExtractedGitHistory(runGit: RunGit, extractRoot: string): Promise<void> {
  const fsck = await runGit(extractRoot, ['fsck', '--full', '--strict', '--no-progress'])
  if (fsck.code !== 0) {
    const detail = markdownTextLines((fsck.stderr.trim() || fsck.stdout.trim())).slice(0, 3).join('; ')
    throw new Error(`This backup's history is damaged and can't be restored (git fsck: ${detail || `exit ${fsck.code}`}).`)
  }
}
