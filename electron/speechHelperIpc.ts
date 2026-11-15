/**
 * IPC for the Mac speech helper (E2). The renderer captures the microphone
 * (getUserMedia → 16 kHz Int16 PCM) and streams it here; SpeechHelperHost
 * forwards it to the long-running helper. Helper events go back only to the
 * webContents that started the session. The same helper reads a page image with
 * Apple Vision (`speech:recognizePage`) and straightens a photographed page (`speech:correctDocument`).
 */
import type { SpeechHelperEventWire } from '../src/platform/nativeContracts.generated'
import type { SpeechHelperHost } from './speechHelperHost'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { sendIpcEvent } from './ipcEvents'

type Sender = { id: number; isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void }
type IpcLike = Pick<IpcRegistrar<{ sender: Sender }, { sender: Sender }>, 'handle' | 'on'>

const speechHelperEventChannel = 'speech:event'

function stringArg(value: unknown) {
  return typeof value === 'string' && value ? value : undefined
}

function bytesArg(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return null
}

export function registerSpeechHelperIpc(ipc: IpcLike, host: SpeechHelperHost) {
  const senders = new Map<string, Sender>()
  host.onEvent((event: SpeechHelperEventWire) => {
    const sender = event.id ? senders.get(event.id) : undefined
    if (!sender || sender.isDestroyed()) return
    sendIpcEvent(sender, speechHelperEventChannel, event)
    if (event.kind === 'ended' && event.id) senders.delete(event.id)
  })

  ipc.handle('speech:start', async (event, rawOptions) => {
    const options = (rawOptions ?? {}) as { id?: unknown; language?: unknown; partials?: unknown }
    const id = stringArg(options.id)
    if (!id) throw new Error('A speech session id is required.')
    senders.set(id, event.sender)
    try {
      return await host.start(id, { language: stringArg(options.language), partials: options.partials !== false })
    } catch (error) {
      senders.delete(id)
      throw error
    }
  })
  ipc.on('speech:pcm', (_event, id, bytes) => {
    const sessionId = stringArg(id)
    const data = bytesArg(bytes)
    if (sessionId && data) host.pcm(sessionId, data)
  })
  ipc.handle('speech:stop', async (_event, id) => {
    const sessionId = stringArg(id)
    return sessionId ? host.stop(sessionId) : { ok: true as const }
  })
  ipc.handle('speech:cancel', async (_event, id) => {
    const sessionId = stringArg(id)
    return sessionId ? host.cancel(sessionId) : { ok: true as const }
  })
  ipc.handle('speech:recognizePage', async (_event, bytes) => {
    const data = bytesArg(bytes)
    if (!data?.byteLength) throw new Error('Text recognition needs the image bytes.')
    return host.recognizePage(data)
  })
  ipc.handle('speech:correctDocument', async (_event, bytes) => {
    const data = bytesArg(bytes)
    if (!data?.byteLength) throw new Error('Document correction needs the image bytes.')
    return host.correctDocument(data)
  })
  ipc.handle('speech:availability', async (_event, language) => host.availability(stringArg(language)))
  ipc.handle('speech:prepare', async (event, rawOptions) => {
    const options = (rawOptions ?? {}) as { language?: unknown; consentToSystemDownload?: unknown; progressId?: unknown }
    const progressId = stringArg(options.progressId)
    const sender = event.sender
    return host.prepare(
      { language: stringArg(options.language), consentToSystemDownload: options.consentToSystemDownload === true },
      (fraction) => {
        if (progressId && !sender.isDestroyed()) sendIpcEvent(sender, speechHelperEventChannel, { kind: 'progress', id: progressId, fraction: fraction ?? -1 })
      },
    )
  })
}
