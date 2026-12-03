/**
 * The shared, content-addressed listening audio cache (docs/learn/listening-mode-design.md, "Audio
 * build"): one per machine, used by every branch and worktree.
 *
 *   ~/Library/Caches/Poutine/learn-audio/      (or $POUTINE_LEARN_AUDIO_CACHE)
 *     masters/<renderHash>.flac                 lossless master (24 kHz mono FLAC), keyed by text + voice + engine
 *     masters/<renderHash>.json                 its timing, takes and alignment report
 *     audio/<audioHash>.m4a                     the app file encoded from a master; the name is the content
 *     audio/<audioHash>.json                    its { durationMs, sentenceOffsetsMs }
 *
 * The model weights stay in the machine's Hugging Face cache (HF_HOME, default ~/.cache/huggingface).
 * A codec or bitrate change re-encodes from the masters (minutes) instead of re-rendering (hours).
 *
 * Files enter `audio/` and `masters/` only by an atomic no-clobber link from a writer-unique temp file, so two
 * builds rendering the same hash at once can't tear a file: an existing name means done. Each
 * checkout's `public/learn-audio/` holds exactly the hashes its manifest references, as APFS
 * clones of the cache (falling back to hard links, then copies). The cache is never pruned by
 * "unreferenced on this branch"; `gcLearnAudioCache` caps it by size and age instead.
 *
 * Build time only (`npm run learn:audio:build`); never imported by the app.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { copyPathSync, hardLinkSync, publishExistingSync, removePathIfPresentSync, removeTreeSync, touchPathMtimeSync, writeFileAtomicSync } from '../../../electron/atomicWrite.ts'
import { learnAudioFileName, unreferencedLearnAudioFiles } from './audioManifest.ts'
import type { LearnAudioManifest } from './types.ts'
import { compareCodePoints } from '../../domain/compareCodePoints.ts'
import { decodeJsonOrThrow, isArrayOf, isNumber, isShape } from '../../domain/jsonDecode.ts'
import { cloneFilesWithCp } from '../../../electron/platform/cloneFiles.ts'
import { hostPlatform } from '../../../electron/platform/host.ts'
import { errnoCode } from '../../domain/errors.ts'
import { joinUnderPath } from '../../domain/vaultPathIdentity.ts'

export interface LearnAudioTiming {
  durationMs: number
  sentenceOffsetsMs: number[]
}

const hashFilePattern = /^([0-9a-f]{16})\.m4a$/u
const timingFilePattern = /^([0-9a-f]{16})\.json$/u
const tempPrefixes = ['.tmp-', '.render-']
/** Temp files younger than this may belong to a render in progress in another checkout. */
const tempMaxAgeMs = 86_400_000

export const learnAudioCacheGcDefaults = { maxBytes: 2_000_000_000, maxAgeMs: 90 * 86_400_000 }

export function learnAudioCacheRoot(env: Record<string, string | undefined> = process.env, home: string = os.homedir()): string {
  return env.POUTINE_LEARN_AUDIO_CACHE || joinUnderPath(home, 'Library/Caches/Poutine/learn-audio')
}

export function learnAudioCacheLayout(root: string): { root: string; audio: string; masters: string } {
  return { root, audio: joinUnderPath(root, 'audio'), masters: joinUnderPath(root, 'masters') }
}

/** The audioHash of a `<audioHash>.m4a` name, or null. */
function learnAudioHashOfFile(name: string): string | null {
  return hashFilePattern.exec(name)?.[1] ?? null
}

const timingFileName = (audioHash: string) => `${audioHash}.json`

/** A writer-unique temp path inside `dir` (same volume as the final name, so the link is atomic). */
export function learnAudioTempPath(dir: string, hash: string, extension = '.m4a'): string {
  return path.join(dir, `.tmp-${process.pid}-${randomBytes(6).toString('hex')}-${hash}${extension}`)
}

export function readCachedLearnAudioTiming(cacheAudioDir: string, audioHash: string): LearnAudioTiming | null {
  try {
    const timing = decodeJsonOrThrow(fs.readFileSync(path.join(cacheAudioDir, timingFileName(audioHash)), 'utf8'), isShape<LearnAudioTiming>({ durationMs: isNumber, sentenceOffsetsMs: isArrayOf(isNumber) }))
    return Number.isInteger(timing.durationMs) && Array.isArray(timing.sentenceOffsetsMs) ? timing : null
  } catch {
    // best-effort: a derived cache: a broken timing file reads as none and the build makes it again
    return null
  }
}

/** Gives `temp` the name `final` unless `final` already exists (then `temp` is discarded). True when stored. */
function linkNoClobber(temp: string, final: string): boolean {
  try {
    hardLinkSync(temp, final)
    return true
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') return false
    // A volume without hard links: rename is still atomic, only last-writer-wins.
    if (fs.existsSync(final)) return false
    publishExistingSync(temp, final)
    return true
  } finally {
    removePathIfPresentSync(temp)
  }
}

/** Writes `<hash>.json` in `dir` unless it exists (first writer wins). */
function writeJsonNoClobber(dir: string, hash: string, value: unknown): void {
  const final = path.join(dir, timingFileName(hash))
  if (fs.existsSync(final)) return
  try {
    writeFileAtomicSync(final, `${JSON.stringify(value)}\n`, { exclusive: true, mode: 0o644 })
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') return
    throw error
  }
}

/** Records a file's timing unless the cache already knows it. */
export function writeCachedLearnAudioTiming(cacheAudioDir: string, audioHash: string, timing: LearnAudioTiming): void {
  writeJsonNoClobber(cacheAudioDir, audioHash, { durationMs: timing.durationMs, sentenceOffsetsMs: timing.sentenceOffsetsMs })
}

/** A master's timing plus how it was made (takes, alignment); stored as `masters/<renderHash>.json`. */
export interface LearnAudioMasterInfo extends LearnAudioTiming {
  [key: string]: unknown
}

export function learnAudioMasterFileName(renderHash: string): string {
  return `${renderHash}.flac`
}

/** The master's info when both `<renderHash>.flac` and a valid `<renderHash>.json` are in `mastersDir`. */
export function readLearnAudioMaster(mastersDir: string, renderHash: string): LearnAudioMasterInfo | null {
  if (!fs.existsSync(path.join(mastersDir, learnAudioMasterFileName(renderHash)))) return null
  return readCachedLearnAudioTiming(mastersDir, renderHash) as LearnAudioMasterInfo | null
}

/**
 * Publishes a finished master (`tempPath`, in `mastersDir`) as `<renderHash>.flac`, info first. If
 * another writer got there first, its master and info win.
 */
export function commitLearnAudioMaster(mastersDir: string, renderHash: string, tempPath: string, info: LearnAudioMasterInfo): LearnAudioMasterInfo {
  writeJsonNoClobber(mastersDir, renderHash, info)
  linkNoClobber(tempPath, path.join(mastersDir, learnAudioMasterFileName(renderHash)))
  return readLearnAudioMaster(mastersDir, renderHash) ?? info
}

/**
 * Publishes a finished render (`tempPath`, in `cacheAudioDir`) as `<audioHash>.m4a`. The timing is
 * written first, so a visible `.m4a` always has it. If another writer got there first, its file and
 * timing win and `stored` is false.
 */
export function commitLearnAudioToCache(cacheAudioDir: string, audioHash: string, tempPath: string, timing: LearnAudioTiming): { stored: boolean; timing: LearnAudioTiming } {
  writeCachedLearnAudioTiming(cacheAudioDir, audioHash, timing)
  const stored = linkNoClobber(tempPath, path.join(cacheAudioDir, learnAudioFileName(audioHash)))
  return { stored, timing: readCachedLearnAudioTiming(cacheAudioDir, audioHash) ?? timing }
}

/** How files get between the cache and a checkout (injected by tests). */
export interface LearnAudioFileCopier {
  /** Clones every source into `destDir` under its own name; throws when the volumes can't clone. */
  clone(sources: readonly string[], destDir: string): void
  link(source: string, destination: string): void
  copy(source: string, destination: string): void
}

function notSupported(message: string): Error {
  return Object.assign(new Error(message), { code: 'ENOTSUP' })
}

/**
 * On macOS, Node's COPYFILE_FICLONE silently copies and COPYFILE_FICLONE_FORCE is ENOSYS, and
 * `cp -c` falls back to copying too, so clone support is decided up front: clonefile(2) needs both
 * directories on one APFS volume (the root volume is always APFS, so compare with its fs type).
 */
function sameApfsVolume(a: string, b: string): boolean {
  return fs.statSync(a).dev === fs.statSync(b).dev && fs.statfsSync(b).type === fs.statfsSync('/').type
}

export const defaultLearnAudioFileCopier: LearnAudioFileCopier = {
  clone(sources, destDir) {
    const [first] = sources
    if (!first) return
    if (hostPlatform() === 'win32') {
      // Windows has no clonefile. A plain copy is the clone step, so a failed force-clone does not
      // fall through to a hard link (the cache and public/ would then share one file).
      for (const source of sources) copyPathSync(source, path.join(destDir, path.basename(source)))
      return
    }
    if (hostPlatform() !== 'darwin') {
      for (const source of sources) copyPathSync(source, path.join(destDir, path.basename(source)), fs.constants.COPYFILE_FICLONE_FORCE)
      return
    }
    if (!sameApfsVolume(path.dirname(first), destDir)) throw notSupported(`${path.dirname(first)} and ${destDir} are not on one APFS volume`)
    // One cp per 500 files (clonefile(2) each; a clone appears whole or not at all).
    for (let index = 0; index < sources.length; index += 500) {
      const failure = cloneFilesWithCp(sources.slice(index, index + 500), destDir)
      if (failure !== null) throw notSupported(`cp -c failed: ${failure}`)
    }
  },
  link: (source, destination) => hardLinkSync(source, destination),
  copy: (source, destination) => copyPathSync(source, destination),
}

type PlaceMethod = 'clone' | 'link' | 'copy'

/**
 * Puts each source into `destDir` under its own name: one batch of clones, else per file a hard
 * link, else a copy (through a temp name, so a copy is never seen half written). Returns the method
 * used per source name. Files already in `destDir` are not touched.
 */
function placeFiles(copier: LearnAudioFileCopier, sources: readonly string[], destDir: string): Map<string, PlaceMethod> {
  const placed = new Map<string, PlaceMethod>()
  try {
    copier.clone(sources, destDir)
    for (const source of sources) placed.set(path.basename(source), 'clone')
    return placed
  } catch {
    // Keep whatever a partial batch cloned; place the rest one by one.
    for (const source of sources) if (fs.existsSync(path.join(destDir, path.basename(source)))) placed.set(path.basename(source), 'clone')
  }
  let linkWorks = true
  for (const source of sources) {
    const name = path.basename(source)
    if (placed.has(name)) continue
    const destination = path.join(destDir, name)
    const temp = path.join(destDir, `.tmp-${process.pid}-${randomBytes(4).toString('hex')}-${name}.tmp`)
    try {
      if (linkWorks) {
        try {
          copier.link(source, temp)
          publishExistingSync(temp, destination)
          placed.set(name, 'link')
          continue
        } catch {
          linkWorks = false
          removePathIfPresentSync(temp)
        }
      }
      copier.copy(source, temp)
      publishExistingSync(temp, destination)
      placed.set(name, 'copy')
    } finally {
      removePathIfPresentSync(temp)
    }
  }
  return placed
}

export interface LearnAudioMaterialiseReport {
  cloned: number
  linked: number
  copied: number
  /** Already in `public/` under its content name. */
  kept: number
  /** Unreferenced files and leftovers deleted from `public/`. */
  removed: string[]
  /** Referenced hashes that are in neither the cache nor `public/`. */
  missing: string[]
}

/**
 * Makes `publicDir` hold exactly the files `manifest` references, taken from the cache, and marks
 * each referenced cache file as just used (mtime/atime) for `gcLearnAudioCache`.
 */
export function materialiseLearnAudio(options: {
  manifest: LearnAudioManifest
  cacheAudioDir: string
  publicDir: string
  copier?: LearnAudioFileCopier
  now?: () => number
}): LearnAudioMaterialiseReport {
  const { manifest, cacheAudioDir, publicDir, copier = defaultLearnAudioFileCopier, now = Date.now } = options
  fs.mkdirSync(publicDir, { recursive: true })
  const present = new Set(fs.readdirSync(publicDir))
  const report: LearnAudioMaterialiseReport = { cloned: 0, linked: 0, copied: 0, kept: 0, removed: [], missing: [] }
  const usedAt = new Date(now())
  const toPlace: string[] = []
  for (const audioHash of new Set(Object.values(manifest.units).map((unit) => unit.audioHash))) {
    const name = learnAudioFileName(audioHash)
    const source = path.join(cacheAudioDir, name)
    const cached = fs.existsSync(source)
    if (cached) touchPathMtimeSync(source, usedAt)
    if (present.has(name)) report.kept += 1
    else if (cached) toPlace.push(source)
    else report.missing.push(audioHash)
  }
  const counted = { clone: 'cloned', link: 'linked', copy: 'copied' } as const
  for (const method of placeFiles(copier, toPlace, publicDir).values()) report[counted[method]] += 1
  report.removed = unreferencedLearnAudioFiles(manifest, fs.readdirSync(publicDir))
  for (const file of report.removed) removePathIfPresentSync(path.join(publicDir, file))
  return report
}

export interface LearnAudioCacheGcReport {
  /** audioHashes deleted, oldest first. */
  deleted: string[]
  freedBytes: number
  remainingBytes: number
  remainingFiles: number
}

/**
 * Prunes the shared cache. Never deletes a hash in `keep` (the current manifest). Deletes other
 * files unused (mtime, set on every materialisation) for longer than `maxAgeMs`, then, while the
 * cache is over `maxBytes`, the least recently used ones. Also removes temp files and orphaned
 * timing files more than a day old (younger ones may belong to a build in progress).
 */
export function gcLearnAudioCache(options: {
  cacheAudioDir: string
  keep: ReadonlySet<string>
  maxBytes: number
  maxAgeMs: number
  now?: () => number
}): LearnAudioCacheGcReport {
  const { cacheAudioDir, keep, maxBytes, maxAgeMs, now = Date.now } = options
  const report: LearnAudioCacheGcReport = { deleted: [], freedBytes: 0, remainingBytes: 0, remainingFiles: 0 }
  if (!fs.existsSync(cacheAudioDir)) return report
  const at = now()
  const names = fs.readdirSync(cacheAudioDir)
  const audio = new Set(names.map(learnAudioHashOfFile).filter((hash): hash is string => hash !== null))
  const stat = (name: string) => fs.statSync(path.join(cacheAudioDir, name), { throwIfNoEntry: false })

  for (const name of names) {
    const orphanTiming = timingFilePattern.exec(name)?.[1]
    const leftover = tempPrefixes.some((prefix) => name.startsWith(prefix)) || (orphanTiming !== undefined && !audio.has(orphanTiming))
    const info = leftover ? stat(name) : undefined
    if (info && at - info.mtimeMs > tempMaxAgeMs) removeTreeSync(path.join(cacheAudioDir, name))
  }

  const entries = [...audio]
    .map((audioHash) => {
      const info = stat(learnAudioFileName(audioHash))
      return { audioHash, lastUsed: info?.mtimeMs ?? 0, bytes: (info?.size ?? 0) + (stat(timingFileName(audioHash))?.size ?? 0) }
    })
    .sort((a, b) => a.lastUsed - b.lastUsed || compareCodePoints(a.audioHash, b.audioHash))
  let total = entries.reduce((sum, entry) => sum + entry.bytes, 0)
  for (const entry of entries) {
    if (keep.has(entry.audioHash)) continue
    if (at - entry.lastUsed <= maxAgeMs && total <= maxBytes) continue
    removePathIfPresentSync(path.join(cacheAudioDir, learnAudioFileName(entry.audioHash)))
    removePathIfPresentSync(path.join(cacheAudioDir, timingFileName(entry.audioHash)))
    report.deleted.push(entry.audioHash)
    report.freedBytes += entry.bytes
    total -= entry.bytes
  }
  report.remainingBytes = total
  report.remainingFiles = entries.length - report.deleted.length
  return report
}
