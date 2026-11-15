/**
 * IPC for "Retry transcription" (E2): when a desktop optional engine
 * (MLX Whisper / whisper.cpp) fails on a transcript's chunk, its source clip
 * stays in the temp retry dir (electron/transcriptionAudioFiles.ts). The
 * transcript panel lists those per transcript and re-runs them, and discards
 * a clip once its recovered text is saved. Nothing here writes to the vault.
 */
import { discardRetainedTranscription, listRetryableTranscriptions, retryTranscription } from './transcriptionAudioFiles'
import type { IpcRegistrar, IpcResult } from '../src/platform/ipcChannels'

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

type TranscriptionRunSettings = { backend: string; language: string; extension: string }

export type TranscriptionRetryDeps<T extends IpcResult<'audio:retryTranscription'>> = {
  tempDir: () => string
  /** The same convert + transcribe pair `audio:transcribe` uses, for the settings the chunk failed with. */
  run: (settings: TranscriptionRunSettings) => { convert: (path: string) => Promise<string>; transcribe: (path: string) => Promise<T> }
}

export function registerTranscriptionRetryIpc<T extends IpcResult<'audio:retryTranscription'>>(ipc: IpcLike, deps: TranscriptionRetryDeps<T>) {
  // Listing is synchronous; resolve it so both channels share the invoke contract.
  ipc.handle('audio:failedTranscriptions', (_event, ownerId) => {
    if (typeof ownerId !== 'string' || !ownerId) return Promise.resolve([])
    return Promise.resolve(listRetryableTranscriptions(deps.tempDir(), ownerId).map(({ retryId, createdAt }) => ({ retryId, createdAt })))
  })
  ipc.handle('audio:discardFailedTranscription', async (_event, retryId) => {
    if (typeof retryId !== 'string' || !retryId) throw new Error('A retry id is required.')
    await discardRetainedTranscription(deps.tempDir(), retryId)
    return { ok: true as const }
  })
  ipc.handle('audio:retryTranscription', async (_event, retryId) => {
    if (typeof retryId !== 'string' || !retryId) throw new Error('A retry id is required.')
    let current: ReturnType<TranscriptionRetryDeps<T>['run']> | null = null
    return retryTranscription({
      tempDir: deps.tempDir(),
      retryId,
      convert: (path, entry) => {
        current = deps.run({ backend: entry.backend ?? 'whisper-cpp', language: entry.language ?? 'en', extension: entry.extension })
        return current.convert(path)
      },
      transcribe: (path) => {
        if (!current) throw new Error('Retry transcription lost its engine settings.')
        return current.transcribe(path)
      },
    })
  })
}
