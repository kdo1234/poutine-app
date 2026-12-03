import { onlyOnOs } from '../support/onOs'
import { readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { expect, test } from './electronTest'
import { builtSpeechHelper, launchPoutine, removeTempRoot } from './electronHarness'

// The preload bridge isn't typed for the e2e tsconfig; this is the slice the spec drives.
type SpeechHelperE2eEvent = { kind: string; id?: string; text?: string }
type SpeechHelperE2eBridge = {
  onEvent: (listener: (event: SpeechHelperE2eEvent) => void) => () => void
  start: (options: { id: string; language: string }) => Promise<unknown>
  pushPcm: (id: string, pcm: Uint8Array) => void
  stop: (id: string) => Promise<unknown>
}
type FoundationModelsE2eBridge = {
  availability: () => Promise<unknown>
  generate?: (request: { id: string; prompt: string; instructions?: string }, onToken: (text: string) => void) => Promise<unknown>
  cancel?: (id: string) => Promise<unknown>
}

// E2: desktop Apple Speech streams 16 kHz PCM from the renderer to ONE
// long-running PoutineSpeechHelper over IPC. The echo engine makes the run
// deterministic (no SpeechAnalyzer assets, no microphone); the real engine is
// covered by the helper's Swift process tests (POUTINE_SPEECH_ENGINE_TESTS=1).
const helperBinary = builtSpeechHelper()

function strayAudio(dir: string) {
  return readdirSync(dir).filter((name) => /\.(?:m4a|wav|webm|caf|aiff?)$/iu.test(name) && name.startsWith('poutine'))
}

test('streams PCM through the long-running speech helper and leaves no audio behind', async () => {
  onlyOnOs(test, ['darwin'], 'PoutineSpeechHelper is a macOS program')
  test.skip(!helperBinary, 'PoutineSpeechHelper is not built (macOS only; built by the e2e globalSetup)')
  const tempBefore = strayAudio(tmpdir())
  const app = await launchPoutine({ vault: 'seeded', env: { POUTINE_SPEECH_HELPER: helperBinary ?? '', POUTINE_SPEECH_HELPER_ENGINE: 'echo' } })
  try {
    const result = await app.page.evaluate(async () => {
      const bridge = (window as unknown as { poutine?: { speechHelper?: SpeechHelperE2eBridge } }).poutine?.speechHelper
      if (!bridge) return null
      const events: Array<{ kind: string; id?: string; text?: string }> = []
      const off = bridge.onEvent((event) => events.push(event))
      const sessions = []
      for (const id of ['e2e-1', 'e2e-2']) {
        const started = await bridge.start({ id, language: 'en-US' })
        bridge.pushPcm(id, new Uint8Array(3200))
        bridge.pushPcm(id, new Uint8Array(3200))
        // Finals and `ended` share the event channel; the stop reply can
        // overtake them, so wait for `ended` like src/platform/desktopSpeech.ts.
        const ended = new Promise<void>((resolve) => {
          const stopWaiting = bridge.onEvent((event) => {
            if (event.id === id && event.kind === 'ended') {
              stopWaiting()
              resolve()
            }
          })
        })
        await bridge.stop(id)
        await ended
        sessions.push({ started, finals: events.filter((event) => event.id === id && event.kind === 'final').map((event) => event.text) })
      }
      off()
      return { sessions, kinds: events.filter((event) => event.id === 'e2e-1').map((event) => event.kind) }
    })
    expect(result).not.toBeNull()
    expect(result?.sessions).toEqual([
      { started: { ok: true, engine: 'echo' }, finals: ['Heard 3200 samples.'] },
      { started: { ok: true, engine: 'echo' }, finals: ['Heard 3200 samples.'] },
    ])
    expect(result?.kinds).toEqual(['started', 'volatile', 'volatile', 'final', 'ended'])
    // Rule: no audio file anywhere (vault, profile, temp).
    expect(readdirSync(app.vaultPath ?? '').filter((name) => /\.(?:m4a|wav|webm|caf)$/iu.test(name))).toEqual([])
    expect(strayAudio(tmpdir())).toEqual(tempBefore)
  } finally {
    await app.close()
    removeTempRoot(app)
  }
})

// E3: Apple Foundation Models run in the SAME helper process (macOS 26).
test('streams an on-device Foundation Models generation through the same helper', async () => {
  onlyOnOs(test, ['darwin'], 'PoutineSpeechHelper is a macOS program')
  test.skip(!helperBinary, 'PoutineSpeechHelper is not built (macOS only; built by the e2e globalSetup)')
  const app = await launchPoutine({ vault: 'seeded', env: { POUTINE_SPEECH_HELPER: helperBinary ?? '', POUTINE_SPEECH_HELPER_ENGINE: 'echo' } })
  try {
    const result = await app.page.evaluate(async () => {
      const bridge = (window as unknown as { poutine?: { appleFoundationModels?: FoundationModelsE2eBridge } }).poutine?.appleFoundationModels
      if (!bridge?.generate) return null
      const availability = await bridge.availability()
      const tokens: string[] = []
      const generation = await bridge.generate({ id: 'e2e-fm', prompt: 'hello there', instructions: 'Be brief.' }, (text) => tokens.push(text))
      const cancelUnknown = await bridge.cancel?.('e2e-unknown')
      return { availability, tokens, generation, cancelUnknown }
    })
    expect(result).not.toBeNull()
    expect(result?.availability).toEqual({ available: true })
    expect(result?.tokens.join('')).toBe('Echo: hello there')
    expect(result?.generation).toEqual({ text: 'Echo: hello there' })
    expect(result?.cancelUnknown).toEqual({ ok: true })
  } finally {
    await app.close()
    removeTempRoot(app)
  }
})
