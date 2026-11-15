/**
 * Temp-file lifecycle for the desktop optional transcription engines
 * (MLX Whisper / whisper.cpp), which need an audio file on disk (E2).
 *
 * Rule: never keep audio for any transcript. The
 * renderer's clip is written to the OS temp dir only for the run; after a
 * transcript comes back (accepted or not) every file is deleted. When a
 * transcript's chunk FAILS, its source clip moves to the temp retry dir
 * (never the vault) with a small JSON sidecar naming the transcript, so the
 * transcript can offer "Retry transcription". A retry never deletes the clip
 * itself: the renderer discards it (`discardRetainedTranscription`) only once
 * the recovered text is saved in the transcript, and keeps it when the retry
 * is rejected again; the launch sweep deletes anything older than 7 days. A failed run with
 * no transcript to retry it (dictation) keeps nothing. Apple Speech (the
 * default) streams PCM to the speech helper and never writes audio at all.
 */
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { removePathIfPresent, removePathIfPresentSync, removeTreeSync, renamePath, writeFileAtomic } from './atomicWrite'
import { decodeJsonOrThrow, isPartialRecord } from '../src/domain/jsonDecode'
import { nowDate, nowMs } from '../src/domain/dateKeys'

const speechRecordingPrefix = 'poutine-speech-'
export const speechRetryDirName = 'poutine-speech-retry'
export const speechRetryLifetimeMs = 7 * 24 * 60 * 60 * 1000

/** Who can retry a failed run, and with which engine settings. */
export type TranscriptionRetryOwner = {
  /** The transcript the audio belongs to. */
  ownerId: string
  /** The id the renderer gave the chunk (its place in the transcript is marked with it); generated when absent or malformed. */
  retryId?: string
  backend?: string
  language?: string
}

export type RetryableTranscription = TranscriptionRetryOwner & {
  retryId: string
  extension: string
  createdAt: string
}

const retryIdPattern = /^poutine-speech-[0-9a-f-]{36}$/u
const sidecarSuffix = '.json'

export async function transcribeTemporaryAudio<T>(options: {
  bytes: Uint8Array
  extension: string
  tempDir: string
  /** Keep the clip for a retry when this run fails (transcripts only). */
  retry?: TranscriptionRetryOwner
  /** Returns the path to transcribe (a converted copy, or the same path). */
  convert: (sourcePath: string) => Promise<string>
  transcribe: (audioPath: string) => Promise<T>
}): Promise<T> {
  const requested = options.retry?.retryId
  const retryId = requested && retryIdPattern.test(requested) && !existsSync(join(options.tempDir, speechRetryDirName, `${requested}${options.extension}`))
    ? requested
    : `${speechRecordingPrefix}${randomUUID()}`
  const sourcePath = join(options.tempDir, `${retryId}${options.extension}`)
  await writeFileAtomic(sourcePath, Buffer.from(options.bytes), { createParents: false })
  let convertedPath: string | undefined
  try {
    convertedPath = await options.convert(sourcePath)
    return await options.transcribe(convertedPath)
  } catch (error) {
    const entry = options.retry ? { ownerId: options.retry.ownerId, backend: options.retry.backend, language: options.retry.language, retryId, extension: options.extension, createdAt: nowDate().toISOString() } : null
    if (entry) await keepForRetry(sourcePath, options.tempDir, entry)
    throw error
  } finally {
    // best-effort: removing a converted file that is already gone
    if (convertedPath && convertedPath !== sourcePath) await removePathIfPresent(convertedPath).catch(() => undefined)
    // Already moved to the retry dir when kept; otherwise nothing stays.
    // best-effort: removing a source file that is already gone
    await removePathIfPresent(sourcePath).catch(() => undefined)
  }
}

async function keepForRetry(sourcePath: string, tempDir: string, entry: RetryableTranscription) {
  const retryDir = join(tempDir, speechRetryDirName)
  const keptPath = join(retryDir, basename(sourcePath))
  try {
    await mkdir(retryDir, { recursive: true })
    await renamePath(sourcePath, keptPath)
    await writeFileAtomic(`${keptPath}${sidecarSuffix}`, JSON.stringify(entry), { createParents: false })
    return true
  } catch {
    // Could not keep it for a retry: never leave it anywhere else.
    // best-effort: removing a kept file that is already gone
    await removePathIfPresent(keptPath).catch(() => undefined)
    return false
  }
}

function readEntry(sidecarPath: string): RetryableTranscription | null {
  try {
    const raw = decodeJsonOrThrow(readFileSync(sidecarPath, 'utf8'), isPartialRecord<RetryableTranscription>)
    if (typeof raw.retryId !== 'string' || !retryIdPattern.test(raw.retryId) || typeof raw.ownerId !== 'string' || typeof raw.extension !== 'string') return null
    return {
      retryId: raw.retryId,
      ownerId: raw.ownerId,
      extension: raw.extension,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString(),
      ...(typeof raw.backend === 'string' ? { backend: raw.backend } : {}),
      ...(typeof raw.language === 'string' ? { language: raw.language } : {}),
    }
  } catch {
    // best-effort: a retry sidecar that is not JSON is skipped
    return null
  }
}

/** Failed transcript chunks whose audio is still kept, oldest first. */
export function listRetryableTranscriptions(tempDir: string, ownerId?: string): RetryableTranscription[] {
  const retryDir = join(tempDir, speechRetryDirName)
  let names: string[]
  try {
    names = readdirSync(retryDir)
  } catch {
    // best-effort: a retry directory that cannot be listed has nothing to retry
    return []
  }
  return names
    .filter((name) => name.endsWith(sidecarSuffix))
    .map((name) => readEntry(join(retryDir, name)))
    .filter((entry): entry is RetryableTranscription => entry !== null && (ownerId === undefined || entry.ownerId === ownerId))
    .filter((entry) => existsSync(join(retryDir, `${entry.retryId}${entry.extension}`)))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}

/** Re-runs a kept clip. It stays kept: the renderer discards it once the text is saved (or there is none). */
export async function retryTranscription<T>(options: {
  tempDir: string
  retryId: string
  convert: (sourcePath: string, entry: RetryableTranscription) => Promise<string>
  transcribe: (audioPath: string, entry: RetryableTranscription) => Promise<T>
}): Promise<T> {
  const retryDir = join(options.tempDir, speechRetryDirName)
  const entry = retryIdPattern.test(options.retryId)
    ? listRetryableTranscriptions(options.tempDir).find((candidate) => candidate.retryId === options.retryId) ?? null
    : null
  const audioPath = entry ? join(retryDir, `${entry.retryId}${entry.extension}`) : ''
  if (!entry || !existsSync(audioPath)) throw new Error('This recording is no longer available to retry (failed audio is kept for 7 days).')
  let convertedPath: string | undefined
  try {
    convertedPath = await options.convert(audioPath, entry)
    return await options.transcribe(convertedPath, entry)
  } finally {
    // best-effort: removing a converted file that is already gone
    if (convertedPath && convertedPath !== audioPath) await removePathIfPresent(convertedPath).catch(() => undefined)
  }
}

/** Deletes a kept clip and its sidecar: its text is saved in the transcript, or it held no speech. */
export async function discardRetainedTranscription(tempDir: string, retryId: string) {
  if (!retryIdPattern.test(retryId)) throw new Error('A retry id is required.')
  const entry = listRetryableTranscriptions(tempDir).find((candidate) => candidate.retryId === retryId)
  if (!entry) return
  const audioPath = join(tempDir, speechRetryDirName, `${entry.retryId}${entry.extension}`)
  // best-effort: removing a retry file that is already gone
  await removePathIfPresent(audioPath).catch(() => undefined)
  // best-effort: removing a retry sidecar that is already gone
  await removePathIfPresent(`${audioPath}${sidecarSuffix}`).catch(() => undefined)
}

/** Startup sweep: delete stray recordings a crash left in temp and retry audio older than 7 days. */
export function sweepTranscriptionAudio(tempDir: string, now = nowMs()) {
  let entries: string[]
  try {
    entries = readdirSync(tempDir)
  } catch {
    // best-effort: a temp directory that cannot be listed has nothing to remove
    return
  }
  for (const name of entries) {
    if (name.startsWith(speechRecordingPrefix) && name !== speechRetryDirName) removeTreeSync(join(tempDir, name))
  }
  const retryDir = join(tempDir, speechRetryDirName)
  if (!existsSync(retryDir)) return
  for (const name of readdirSync(retryDir)) {
    const path = join(retryDir, name)
    try {
      if (now - statSync(path).mtimeMs > speechRetryLifetimeMs) {
        removePathIfPresentSync(path)
        if (!name.endsWith(sidecarSuffix)) removePathIfPresentSync(`${path}${sidecarSuffix}`)
      }
    } catch {
      // best-effort: a retry file that has already gone
      /* already gone */
    }
  }
}
