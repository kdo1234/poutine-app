/**
 * audio:transcribe IPC. Retry channels stay in transcriptionRetryIpc.ts.
 */
import { tmpdir } from 'node:os'
import { audioFileExtensionForMime } from '../src/domain/mediaTypes'
import type { TranscriptBackend, TranscriptLanguage } from '../src/domain/types'
import type { IpcRegistrar, IpcResult } from '../src/platform/ipcChannels'
import { transcribeTemporaryAudio } from './transcriptionAudioFiles'
import { transcriptBackendOption, transcriptLanguageOption } from './transcriptOptions'

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

export type AudioIpcDeps = {
  /** The same convert + transcribe pair the retry channel uses, for this run's options. */
  run: (backend: TranscriptBackend, language: TranscriptLanguage, extension: string) => {
    convert: (audioPath: string) => Promise<string>
    transcribe: (audioPath: string) => Promise<IpcResult<'audio:transcribe'>>
  }
}

export function registerAudioIpc(ipc: IpcLike, deps: AudioIpcDeps): void {
  ipc.handle('audio:transcribe', async (
    _event,
    bytes,
    mimeType,
    options,
  ) => {
    // SEC-1: the language reaches a command line and the MLX Whisper Python source.
    const backend = transcriptBackendOption(options?.backend)
    const language = transcriptLanguageOption(options?.language)
    const extension = audioFileExtensionForMime(mimeType)
    // E2: temp only for the run; deleted after the transcript. A failed
    // transcript chunk is kept in the temp retry dir (never the vault) for
    // "Retry transcription" (at most 7 days).
    return transcribeTemporaryAudio({
      bytes: bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes),
      extension,
      tempDir: tmpdir(),
      ...(typeof options?.retryOwnerId === 'string' && options.retryOwnerId ? { retry: { ownerId: options.retryOwnerId, backend, language, ...(typeof options.retryId === 'string' ? { retryId: options.retryId } : {}) } } : {}),
      ...deps.run(backend, language, extension),
    })
  })
}
