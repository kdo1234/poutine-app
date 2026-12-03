import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { SpeechHelperCommandWire, SpeechHelperEventWire } from '../src/platform/nativeContracts.generated'
import { AppleFoundationModelsClient, appleFoundationModelsEventChannel, registerAppleFoundationModelsIpc } from './appleFoundationModelsClient'
import { SpeechHelperHost, type SpeechHelperChild } from './speechHelperHost'

// E3: Apple Foundation Models on macOS through the SAME long-running speech
// helper (TS half of the `llm*` commands in
// shared/contracts/native/speech-helper.json; the Swift half is
// mac/BluetoothSyncHelper/Tests/PoutineSpeechHelperTests/FoundationModelsHelperTests.swift).

class FakeHelper extends EventEmitter {
  readonly commands: SpeechHelperCommandWire[] = []
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  readonly stdin = {
    write: (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        const command = JSON.parse(line) as SpeechHelperCommandWire
        this.commands.push(command)
        queueMicrotask(() => this.respond(command))
      }
      return true
    },
    end: () => undefined,
  }
  respond: (command: SpeechHelperCommandWire) => void = () => undefined
  emitEvent(event: SpeechHelperEventWire) {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(event)}\n`))
  }
  kill() { return true }
}

function setup(respond: (helper: FakeHelper, command: SpeechHelperCommandWire) => void, overrides: Partial<ConstructorParameters<typeof SpeechHelperHost>[0]> = {}) {
  const helper = new FakeHelper()
  helper.respond = (command) => respond(helper, command)
  const spawn = vi.fn(() => helper as unknown as SpeechHelperChild)
  const speech = new SpeechHelperHost({ executablePath: () => '/helper/PoutineSpeechHelper', exists: () => true, spawn, ...overrides })
  return { helper, spawn, speech, client: new AppleFoundationModelsClient(speech, 'darwin') }
}

describe('AppleFoundationModelsClient (E3, macOS)', () => {
  it('does not start the speech helper off Darwin', async () => {
    const { spawn, speech } = setup(() => undefined)
    const client = new AppleFoundationModelsClient(speech, 'win32')
    await expect(client.availability()).resolves.toEqual({ available: false, reason: 'deviceNotEligible' })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reports the system model available through the shared speech helper', async () => {
    const { client, helper } = setup((fake, command) => {
      if (command.command === 'llmAvailability') fake.emitEvent({ kind: 'availability', id: command.id, state: 'ready', managedBySystem: true, engine: 'apple-fm' })
    })
    await expect(client.availability()).resolves.toEqual({ available: true })
    expect(helper.commands.map((command) => command.command)).toEqual(['llmAvailability'])
  })

  it('passes the unavailable reason key (model not ready, Apple Intelligence off, ineligible device)', async () => {
    const { client } = setup((fake, command) => {
      fake.emitEvent({ kind: 'availability', id: command.id, state: 'unavailable', code: 'modelNotReady', reason: 'The on-device model is still downloading.', managedBySystem: true, engine: 'apple-fm' })
    })
    await expect(client.availability()).resolves.toEqual({ available: false, reason: 'modelNotReady' })
  })

  it('rejects with the cause for a missing helper binary or an unknown helper answer, never a made-up reason', async () => {
    const { client } = setup(() => undefined, { exists: () => false })
    await expect(client.availability()).rejects.toThrow(/copy of Poutine is incomplete/)
    const { client: answered } = setup((fake, command) => {
      if (command.command === 'llmAvailability') fake.emitEvent({ kind: 'availability', id: command.id, state: 'unavailable', code: 'unknown', reason: 'The model refused.', engine: 'apple-fm' })
    })
    await expect(answered.availability()).rejects.toThrow('The model refused.')
  })

  it('shares ONE helper process with speech', async () => {
    const { client, speech, spawn } = setup((fake, command) => {
      if (command.command === 'llmAvailability') fake.emitEvent({ kind: 'availability', id: command.id, state: 'ready', engine: 'apple-fm' })
      if (command.command === 'availability') fake.emitEvent({ kind: 'availability', id: command.id, state: 'ready', engine: 'apple-speechanalyzer' })
    })
    await client.availability()
    await speech.availability('en-US')
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('streams tokens and resolves with the full text', async () => {
    const { client, helper } = setup((fake, command) => {
      if (command.command !== 'llmGenerate') return
      fake.emitEvent({ kind: 'token', id: command.id, text: 'Hel' })
      fake.emitEvent({ kind: 'token', id: 'someone-else', text: 'XX' })
      fake.emitEvent({ kind: 'token', id: command.id, text: 'lo.' })
      fake.emitEvent({ kind: 'done', id: command.id, text: 'Hello.' })
    })
    const tokens: string[] = []
    await expect(client.generate('g1', { prompt: 'user: hi', instructions: 'Be brief.', temperature: 0.2, maxTokens: 64 }, (text) => tokens.push(text)))
      .resolves.toEqual({ text: 'Hello.' })
    expect(tokens).toEqual(['Hel', 'lo.'])
    expect(helper.commands[0]).toEqual({ id: 'g1', command: 'llmGenerate', prompt: 'user: hi', instructions: 'Be brief.', temperature: 0.2, maxTokens: 64 })
  })

  it('rejects with the helper error code (never a silent empty answer)', async () => {
    const { client } = setup((fake, command) => {
      fake.emitEvent({ kind: 'error', id: command.id, fatal: true, code: 'appleIntelligenceNotEnabled', message: 'Turn on Apple Intelligence in Settings to use the on-device model.' })
    })
    await expect(client.generate('g1', { prompt: 'hi' }, () => undefined)).rejects.toMatchObject({ code: 'appleIntelligenceNotEnabled', message: expect.stringMatching(/Settings/) })
  })

  it('cancel sends llmCancel and the generation resolves as cancelled with what streamed so far', async () => {
    const { client, helper } = setup((fake, command) => {
      if (command.command === 'llmGenerate') fake.emitEvent({ kind: 'token', id: command.id, text: 'Partial' })
      if (command.command === 'llmCancel') fake.emitEvent({ kind: 'ended', id: command.id })
    })
    const tokens: string[] = []
    const generation = client.generate('g1', { prompt: 'hi' }, (text) => tokens.push(text))
    await vi.waitFor(() => expect(tokens).toEqual(['Partial']))
    client.cancel('g1')
    await expect(generation).resolves.toEqual({ text: 'Partial', cancelled: true })
    expect(helper.commands.map((command) => command.command)).toEqual(['llmGenerate', 'llmCancel'])
  })

  it('a helper crash mid-generation rejects with helper-crashed', async () => {
    const { client, helper } = setup(() => undefined)
    const generation = client.generate('g1', { prompt: 'hi' }, () => undefined)
    await vi.waitFor(() => expect(helper.commands).toHaveLength(1))
    helper.emit('exit', null, 'SIGKILL')
    await expect(generation).rejects.toMatchObject({ code: 'helper-crashed' })
  })
})

describe('registerAppleFoundationModelsIpc', () => {
  type Handler = (event: { sender: FakeSender }, ...args: unknown[]) => unknown
  type FakeSender = { id: number; isDestroyed(): boolean; send: (channel: string, ...args: unknown[]) => void }

  function ipcHarness() {
    const handlers = new Map<string, Handler>()
    const ipc = { handle: (channel: string, handler: unknown) => { handlers.set(channel, handler as Handler) } }
    const sender = { id: 1, isDestroyed: () => false, send: vi.fn<(channel: string, ...args: unknown[]) => void>() }
    return { handlers, ipc, sender }
  }

  it('forwards tokens to the calling window and returns the full text', async () => {
    const { client } = setup((fake, command) => {
      if (command.command !== 'llmGenerate') return
      fake.emitEvent({ kind: 'token', id: command.id, text: 'Hi' })
      fake.emitEvent({ kind: 'done', id: command.id, text: 'Hi' })
    })
    const { handlers, ipc, sender } = ipcHarness()
    registerAppleFoundationModelsIpc(ipc, client)
    await expect(handlers.get('appleFm:generate')?.({ sender }, { id: 'g1', prompt: 'hello' })).resolves.toEqual({ text: 'Hi' })
    expect(sender.send.mock.calls).toEqual([
      [appleFoundationModelsEventChannel, { id: 'g1', kind: 'token', text: 'Hi' }],
      [appleFoundationModelsEventChannel, { id: 'g1', kind: 'end' }],
    ])
  })

  it('keeps the error code across the IPC boundary and validates input', async () => {
    const { client } = setup((fake, command) => {
      fake.emitEvent({ kind: 'error', id: command.id, fatal: true, code: 'modelNotReady', message: 'Still downloading.' })
    })
    const { handlers, ipc, sender } = ipcHarness()
    registerAppleFoundationModelsIpc(ipc, client)
    await expect(handlers.get('appleFm:generate')?.({ sender }, { id: 'g1', prompt: 'hello' })).rejects.toMatchObject({ name: 'SpeechHelperError', code: 'modelNotReady', message: 'Still downloading.' })
    await expect(handlers.get('appleFm:generate')?.({ sender }, { id: '', prompt: 'hello' })).rejects.toThrow(/id/)
  })
})
