import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  discardRetainedTranscription,
  listRetryableTranscriptions,
  retryTranscription,
  speechRetryDirName,
  speechRetryLifetimeMs,
  sweepTranscriptionAudio,
  transcribeTemporaryAudio,
} from './transcriptionAudioFiles'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// Rule (E2): desktop optional engines (MLX Whisper / whisper.cpp)
// get the renderer's audio over IPC; main writes it to temp only for the
// transcription run. No audio may remain after a successful transcript; a
// failed transcription of a transcript keeps it in the temp retry dir (never
// the vault) until "Retry transcription" succeeds or 7 days pass.

const roots: string[] = []
afterEach(() => { roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })) })

function tempRoot() {
  const root = temp.make('poutine-audit-')
  roots.push(root)
  return root
}

function audioFilesUnder(root: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) out.push(...audioFilesUnder(path))
    else if (/\.(?:webm|wav|m4a|mp4|ogg)$/iu.test(entry.name)) out.push(path)
  }
  return out
}

const convertToWav = async (path: string) => {
  const wav = `${path}.wav`
  writeFileSync(wav, 'RIFF')
  return wav
}

describe('desktop optional-engine transcription audio (E2)', () => {
  it('leaves no audio file anywhere after a successful transcript', async () => {
    const root = tempRoot()
    const result = await transcribeTemporaryAudio({
      bytes: new Uint8Array([1, 2, 3]),
      extension: '.webm',
      tempDir: root,
      convert: convertToWav,
      transcribe: async (wavPath) => {
        expect(existsSync(wavPath)).toBe(true)
        return { text: 'hello', accepted: true }
      },
    })
    expect(result).toEqual({ text: 'hello', accepted: true })
    expect(audioFilesUnder(root)).toEqual([])
  })

  it('deletes the audio when the transcript is empty / not accepted', async () => {
    const root = tempRoot()
    await transcribeTemporaryAudio({ bytes: new Uint8Array([1]), extension: '.webm', tempDir: root, convert: convertToWav, transcribe: async () => ({ text: '', accepted: false }) })
    expect(audioFilesUnder(root)).toEqual([])
  })

  it('keeps only the source audio, in the temp retry dir, when a transcript chunk fails', async () => {
    const root = tempRoot()
    const failure = await transcribeTemporaryAudio({
      bytes: new Uint8Array([1, 2]),
      extension: '.webm',
      tempDir: root,
      retry: { ownerId: 'transcript_1', backend: 'whisper-cpp', language: 'en' },
      convert: convertToWav,
      transcribe: async () => { throw new Error('whisper-cli: not found') },
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('whisper-cli: not found')
    const kept = audioFilesUnder(root)
    expect(kept).toHaveLength(1)
    expect(kept[0]).toContain(join(root, speechRetryDirName))
    expect(kept[0]).toMatch(/\.webm$/u)
    expect(listRetryableTranscriptions(root, 'transcript_1')).toEqual([
      expect.objectContaining({ retryId: expect.stringMatching(/^poutine-speech-[0-9a-f-]{36}$/u), ownerId: 'transcript_1', backend: 'whisper-cpp', language: 'en' }),
    ])
    expect(listRetryableTranscriptions(root, 'transcript_2')).toEqual([])
  })

  it('deletes the audio of a failed run that has nothing to retry it (no transcript owner)', async () => {
    const root = tempRoot()
    await expect(transcribeTemporaryAudio({
      bytes: new Uint8Array([1, 2]),
      extension: '.webm',
      tempDir: root,
      convert: convertToWav,
      transcribe: async () => { throw new Error('boom') },
    })).rejects.toThrow('boom')
    expect(audioFilesUnder(root)).toEqual([])
  })

  it('keeps a failed chunk under the id the renderer gave it (its place in the transcript is marked with it)', async () => {
    const root = tempRoot()
    const retryId = 'poutine-speech-00000000-0000-4000-8000-0000000000aa'
    await transcribeTemporaryAudio({
      bytes: new Uint8Array([1]), extension: '.webm', tempDir: root, retry: { ownerId: 't', retryId }, convert: convertToWav,
      transcribe: async () => { throw new Error('offline') },
    }).catch(() => undefined)
    expect(listRetryableTranscriptions(root, 't').map((entry) => entry.retryId)).toEqual([retryId])
    // A malformed id is never used as a file name.
    await transcribeTemporaryAudio({
      bytes: new Uint8Array([1]), extension: '.webm', tempDir: root, retry: { ownerId: 't', retryId: '../../escape' }, convert: convertToWav,
      transcribe: async () => { throw new Error('offline') },
    }).catch(() => undefined)
    const others = listRetryableTranscriptions(root, 't').map((entry) => entry.retryId).filter((id) => id !== retryId)
    expect(others).toEqual([expect.stringMatching(/^poutine-speech-[0-9a-f-]{36}$/u)])
  })

  it('retry re-runs the kept audio and keeps it until the renderer discards it (text saved)', async () => {
    const root = tempRoot()
    const retryId = 'poutine-speech-00000000-0000-4000-8000-0000000000b1'
    await transcribeTemporaryAudio({
      bytes: new Uint8Array([1, 2]),
      extension: '.webm',
      tempDir: root,
      retry: { ownerId: 'transcript_1', retryId },
      convert: convertToWav,
      transcribe: async () => { throw new Error('offline') },
    }).catch(() => undefined)
    const seen: string[] = []
    const result = await retryTranscription({
      tempDir: root,
      retryId,
      convert: convertToWav,
      transcribe: async (path, entry) => {
        seen.push(entry.ownerId)
        expect(existsSync(path)).toBe(true)
        return { text: 'recovered words', accepted: true }
      },
    })
    expect(result).toEqual({ text: 'recovered words', accepted: true })
    expect(seen).toEqual(['transcript_1'])
    // Not yet deleted: the text is not saved in the transcript yet.
    expect(audioFilesUnder(root)).toHaveLength(1)
    await discardRetainedTranscription(root, retryId)
    expect(audioFilesUnder(root)).toEqual([])
    expect(listRetryableTranscriptions(root, 'transcript_1')).toEqual([])
    expect(readdirSync(join(root, speechRetryDirName))).toEqual([])
  })

  it('a failed retry keeps the audio for the next attempt', async () => {
    const root = tempRoot()
    const retryId = 'poutine-speech-00000000-0000-4000-8000-0000000000b2'
    await transcribeTemporaryAudio({
      bytes: new Uint8Array([1, 2]), extension: '.webm', tempDir: root, retry: { ownerId: 't', retryId }, convert: convertToWav,
      transcribe: async () => { throw new Error('offline') },
    }).catch(() => undefined)
    await expect(retryTranscription({
      tempDir: root, retryId, convert: convertToWav,
      transcribe: async () => { throw new Error('still offline') },
    })).rejects.toThrow('still offline')
    expect(audioFilesUnder(root)).toHaveLength(1)
    expect(listRetryableTranscriptions(root, 't')).toHaveLength(1)
  })

  it('retry of an unknown or path-like id fails without touching anything', async () => {
    const root = tempRoot()
    const noop = async () => ({ text: 'x' })
    await expect(retryTranscription({ tempDir: root, retryId: 'poutine-speech-missing', convert: convertToWav, transcribe: noop })).rejects.toThrow(/no longer available/)
    await expect(retryTranscription({ tempDir: root, retryId: '../etc/passwd', convert: convertToWav, transcribe: noop })).rejects.toThrow(/no longer available/)
  })

  it('lists failures oldest first', async () => {
    const root = tempRoot()
    const ids = ['poutine-speech-00000000-0000-4000-8000-0000000000c2', 'poutine-speech-00000000-0000-4000-8000-0000000000c1']
    for (const retryId of ids) {
      await transcribeTemporaryAudio({
        bytes: new Uint8Array([1]), extension: '.webm', tempDir: root, retry: { ownerId: 't', retryId }, convert: convertToWav,
        transcribe: async () => { throw new Error('x') },
      }).catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(listRetryableTranscriptions(root, 't').map((entry) => entry.retryId)).toEqual(ids)
  })

  it('sweeps stray recordings and expired retry audio', () => {
    const root = tempRoot()
    const retryDir = join(root, speechRetryDirName)
    writeFileSync(join(root, 'poutine-speech-stray.webm'), 'x')
    writeFileSync(join(root, 'notes.txt'), 'x')
    rmSync(retryDir, { recursive: true, force: true })
    mkdirSync(retryDir)
    writeFileSync(join(retryDir, 'fresh.webm'), 'x')
    writeFileSync(join(retryDir, 'fresh.webm.json'), '{}')
    writeFileSync(join(retryDir, 'six-days.webm'), 'x')
    writeFileSync(join(retryDir, 'stale.webm'), 'x')
    writeFileSync(join(retryDir, 'stale.webm.json'), '{}')
    const sixDays = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)
    utimesSync(join(retryDir, 'six-days.webm'), sixDays, sixDays)
    const old = new Date(Date.now() - speechRetryLifetimeMs - 60 * 60 * 1000)
    utimesSync(join(retryDir, 'stale.webm'), old, old)
    utimesSync(join(retryDir, 'stale.webm.json'), old, old)
    sweepTranscriptionAudio(root)
    expect(speechRetryLifetimeMs).toBe(7 * 24 * 60 * 60 * 1000)
    expect(existsSync(join(root, 'poutine-speech-stray.webm'))).toBe(false)
    expect(existsSync(join(root, 'notes.txt'))).toBe(true)
    expect(existsSync(join(retryDir, 'fresh.webm'))).toBe(true)
    expect(existsSync(join(retryDir, 'fresh.webm.json'))).toBe(true)
    expect(existsSync(join(retryDir, 'six-days.webm'))).toBe(true)
    expect(existsSync(join(retryDir, 'stale.webm'))).toBe(false)
    expect(existsSync(join(retryDir, 'stale.webm.json'))).toBe(false)
    expect(statSync(retryDir).isDirectory()).toBe(true)
  })
})
