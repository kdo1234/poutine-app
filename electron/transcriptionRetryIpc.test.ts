import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'


import { afterEach, describe, expect, it, vi } from 'vitest'
import { transcribeTemporaryAudio } from './transcriptionAudioFiles'
import { registerTranscriptionRetryIpc } from './transcriptionRetryIpc'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// E2: "Retry transcription" for a transcript whose desktop (Whisper) chunk
// failed — main lists the kept clips per transcript and re-runs one.

const roots: string[] = []
afterEach(() => { roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })) })

type Handler = (event: unknown, ...args: unknown[]) => unknown

function harness(transcribe: (path: string, settings: { backend: string; language: string }) => Promise<{ text: string; accepted?: boolean }>) {
  const tempDir = temp.make('poutine-retry-ipc-')
  roots.push(tempDir)
  const handlers = new Map<string, Handler>()
  const run = vi.fn((settings: { backend: string; language: string }) => ({
    convert: async (path: string) => {
      const wav = `${path}.wav`
      writeFileSync(wav, 'RIFF')
      return wav
    },
    transcribe: (path: string) => transcribe(path, settings),
  }))
  registerTranscriptionRetryIpc({ handle: (channel, handler) => { handlers.set(channel, handler as never) } }, { tempDir: () => tempDir, run })
  return { tempDir, handlers, run }
}

async function failChunk(tempDir: string, ownerId: string) {
  const retryId = `poutine-speech-${randomUUID()}`
  await transcribeTemporaryAudio({
    bytes: new Uint8Array([1, 2]),
    extension: '.webm',
    tempDir,
    retry: { ownerId, backend: 'mlx-whisper', language: 'auto', retryId },
    convert: async (path) => path,
    transcribe: async () => { throw new Error('offline') },
  }).catch(() => undefined)
  return retryId
}

describe('registerTranscriptionRetryIpc (E2)', () => {
  it('lists the failed chunks of one transcript', async () => {
    const { tempDir, handlers } = harness(async () => ({ text: 'x' }))
    const retryId = await failChunk(tempDir, 'transcript_a')
    await failChunk(tempDir, 'transcript_b')
    await expect(handlers.get('audio:failedTranscriptions')?.({}, 'transcript_a')).resolves.toEqual([
      { retryId, createdAt: expect.any(String) },
    ])
    await expect(handlers.get('audio:failedTranscriptions')?.({}, '')).resolves.toEqual([])
  })

  it('re-runs a failed chunk with the engine settings it failed with, and forgets it once discarded', async () => {
    const { tempDir, handlers, run } = harness(async () => ({ text: 'Recovered.', accepted: true }))
    const retryId = await failChunk(tempDir, 'transcript_a')
    await expect(handlers.get('audio:retryTranscription')?.({}, retryId)).resolves.toEqual({ text: 'Recovered.', accepted: true })
    expect(run).toHaveBeenCalledWith({ backend: 'mlx-whisper', language: 'auto', extension: '.webm' })
    // Still listed until the renderer has saved the text and discards the audio.
    await expect(handlers.get('audio:failedTranscriptions')?.({}, 'transcript_a')).resolves.toEqual([{ retryId, createdAt: expect.any(String) }])
    await expect(handlers.get('audio:discardFailedTranscription')?.({}, retryId)).resolves.toEqual({ ok: true })
    await expect(handlers.get('audio:failedTranscriptions')?.({}, 'transcript_a')).resolves.toEqual([])
  })

  it('rejects a bad retry id', async () => {
    const { handlers } = harness(async () => ({ text: 'x' }))
    await expect(handlers.get('audio:retryTranscription')?.({}, 42)).rejects.toThrow(/retry id/)
    await expect(handlers.get('audio:discardFailedTranscription')?.({}, '../x')).rejects.toThrow(/retry id/)
  })
})
