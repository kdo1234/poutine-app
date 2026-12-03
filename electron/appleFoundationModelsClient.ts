/**
 * Electron main-side client for Apple Foundation Models on macOS (E3). The
 * on-device `SystemLanguageModel` runs in the SAME long-running, signed
 * `PoutineSpeechHelper` that serves speech (electron/speechHelperHost.ts):
 * `llmAvailability` / `llmGenerate` / `llmCancel` in
 * shared/contracts/native/speech-helper.json. Tokens stream back to the
 * calling window; every failure (missing helper, Apple Intelligence off,
 * model still downloading, crash) is an error with a code — never a silent
 * empty answer. The renderer wraps it as the `apple-fm` LlmEngine
 * (src/services/engines/appleFoundationModelsLlmEngine.ts).
 */
import type { SpeechHelperEventWire } from '../src/platform/nativeContracts.generated'
import { hostPlatform } from './platform/host'
import { SpeechHelperError, type SpeechHelperHost } from './speechHelperHost'
import { isAppleFoundationModelsUnavailableReason } from '../src/domain/appleFoundationModelsReason'
import type { IpcRegistrar, IpcResult } from '../src/platform/ipcChannels'
import { sendIpcEvent } from './ipcEvents'

export type AppleFoundationModelsGenerateOptions = {
  prompt: string
  instructions?: string
  temperature?: number
  maxTokens?: number
}

/** The iOS PoutineFoundationModels plugin's `availability()`, with the reason closed to the model's wire keys. */
export type AppleFoundationModelsAvailabilityResult = IpcResult<'appleFm:availability'>

export class AppleFoundationModelsClient {
  private readonly helper: SpeechHelperHost | null
  private readonly platform: NodeJS.Platform
  private requestCounter = 0

  constructor(helper: SpeechHelperHost | null, platform: NodeJS.Platform = hostPlatform()) {
    this.helper = helper
    this.platform = platform
  }

  private helperOrThrow(): SpeechHelperHost {
    if (!this.helper) throw new SpeechHelperError('Speech is not available on this system.', 'unavailable')
    return this.helper
  }

  async availability(): Promise<AppleFoundationModelsAvailabilityResult> {
    // Apple's system model is a Darwin helper. Other desktops are not eligible and do not start it.
    if (this.platform !== 'darwin') return { available: false, reason: 'deviceNotEligible' }
    const id = `apple-fm-availability-${++this.requestCounter}`
    // A missing helper binary, a crash or a timeout rejects with its cause; the engine shows it as unavailable.
    const event = await this.helperOrThrow().request({ id, command: 'llmAvailability' }, (candidate) => candidate.kind === 'availability' || candidate.kind === 'error')
    if (event.kind === 'availability' && event.state === 'ready') return { available: true }
    if (isAppleFoundationModelsUnavailableReason(event.code)) return { available: false, reason: event.code }
    throw new SpeechHelperError(event.message ?? event.reason ?? 'Apple Intelligence is unavailable.', event.code)
  }

  /** Streams deltas to `onToken`; resolves with the full text (or what streamed before a cancel). */
  async generate(id: string, options: AppleFoundationModelsGenerateOptions, onToken: (text: string) => void): Promise<{ text: string; cancelled?: true }> {
    let streamed = ''
    const helper = this.helperOrThrow()
    const unsubscribe = helper.onEvent((event) => {
      if (event.id !== id || event.kind !== 'token' || !event.text) return
      streamed += event.text
      onToken(event.text)
    })
    try {
      const event: SpeechHelperEventWire = await helper.request(
        {
          id,
          command: 'llmGenerate',
          prompt: options.prompt,
          ...(options.instructions ? { instructions: options.instructions } : {}),
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
          ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        },
        (candidate) => candidate.kind === 'done' || candidate.kind === 'ended' || (candidate.kind === 'error' && candidate.fatal === true),
        0,
      )
      if (event.kind === 'error') throw new SpeechHelperError(event.message ?? 'The on-device model failed.', event.code)
      if (event.kind === 'ended') return { text: streamed, cancelled: true }
      return { text: event.text ?? streamed }
    } finally {
      unsubscribe()
    }
  }

  cancel(id: string) {
    this.helperOrThrow().notify({ id, command: 'llmCancel' })
  }
}

// ---------------------------------------------------------------------------
// IPC

export const appleFoundationModelsEventChannel = 'appleFm:event'

type Sender = { id: number; isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void }
type IpcLike = Pick<IpcRegistrar<{ sender: Sender }>, 'handle'>

function optionalNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function registerAppleFoundationModelsIpc(ipc: IpcLike, client: AppleFoundationModelsClient) {
  ipc.handle('appleFm:availability', async () => client.availability())
  ipc.handle('appleFm:generate', async (event, rawOptions) => {
    const options = (rawOptions ?? {}) as Record<string, unknown>
    const id = typeof options.id === 'string' ? options.id : ''
    const prompt = typeof options.prompt === 'string' ? options.prompt : ''
    if (!id) throw new Error('A generation id is required.')
    if (!prompt) throw new Error('A prompt is required.')
    const sender = event.sender
    // Tokens and `end` share the event channel; the invoke reply can overtake
    // them, so the preload waits for `end` before resolving (like speech's `ended`).
    const send = (payload: { id: string; kind: 'token' | 'end'; text?: string }) => {
      if (!sender.isDestroyed()) sendIpcEvent(sender, appleFoundationModelsEventChannel, payload)
    }
    return client.generate(
      id,
      {
        prompt,
        ...(typeof options.instructions === 'string' && options.instructions ? { instructions: options.instructions } : {}),
        ...(optionalNumber(options.temperature) !== undefined ? { temperature: optionalNumber(options.temperature) } : {}),
        ...(optionalNumber(options.maxTokens) !== undefined ? { maxTokens: optionalNumber(options.maxTokens) } : {}),
      },
      (text) => send({ id, kind: 'token', text }),
    ).finally(() => send({ id, kind: 'end' }))
  })
  ipc.handle('appleFm:cancel', (_event, id) => {
    if (typeof id === 'string' && id) client.cancel(id)
    return Promise.resolve({ ok: true as const })
  })
}
