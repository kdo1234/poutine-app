import { describe, expect, it, vi } from 'vitest'
import { createAppleFoundationModelsLlmEngine, type AppleFoundationModelsBridge } from './appleFoundationModelsLlmEngine'
import { at } from '../../test/at';

function fakeBridge(overrides: Partial<AppleFoundationModelsBridge> = {}): AppleFoundationModelsBridge {
  return {
    availability: vi.fn(async () => ({ available: true })),
    respond: vi.fn(async () => ({ text: 'hi' })),
    ...overrides,
  }
}

const contents = (events: unknown[]) => (events as Array<{ content: string }>).map((event) => event.content)

describe('createAppleFoundationModelsLlmEngine', () => {
  it('is a local, OS-managed engine', () => {
    const engine = createAppleFoundationModelsLlmEngine(fakeBridge())
    expect(engine.id).toBe('apple-fm')
    expect(engine.local).toBe(true)
  })

  it('reports ready when the bridge says available', async () => {
    const engine = createAppleFoundationModelsLlmEngine(fakeBridge({ availability: vi.fn(async () => ({ available: true })) }))
    await expect(engine.availability()).resolves.toEqual({ state: 'ready', managedBySystem: true })
  })

  it('maps deviceNotEligible / appleIntelligenceNotEnabled to unsupported with an actionable reason', async () => {
    const ineligible = createAppleFoundationModelsLlmEngine(fakeBridge({
      availability: vi.fn(async () => ({ available: false, reason: 'deviceNotEligible' })),
    }))
    await expect(ineligible.availability()).resolves.toEqual({
      state: 'unsupported',
      managedBySystem: true,
      reason: 'Apple Intelligence is not supported on this device.',
    })

    const disabled = createAppleFoundationModelsLlmEngine(fakeBridge({
      availability: vi.fn(async () => ({ available: false, reason: 'appleIntelligenceNotEnabled' })),
    }))
    const disabledAvailability = await disabled.availability()
    expect(disabledAvailability.state).toBe('unsupported')
    expect(disabledAvailability.reason).toMatch(/Settings/)
  })

  it('maps modelNotReady to a temporary unavailable state', async () => {
    const engine = createAppleFoundationModelsLlmEngine(fakeBridge({
      availability: vi.fn(async () => ({ available: false, reason: 'modelNotReady' })),
    }))
    const availability = await engine.availability()
    expect(availability.state).toBe('unavailable')
    expect(availability.reason).toMatch(/downloading/)
  })

  it('falls back to unavailable for an unrecognized reason', async () => {
    const engine = createAppleFoundationModelsLlmEngine(fakeBridge({
      availability: vi.fn(async () => ({ available: false, reason: 'somethingNew' })),
    }))
    await expect(engine.availability()).resolves.toEqual({ state: 'unavailable', managedBySystem: true, reason: 'somethingNew' })
  })

  it('streams a single done chunk from the single-shot respond bridge', async () => {
    const respond = vi.fn(async (options: { prompt: string }) => ({ text: `echo: ${options.prompt}` }))
    const engine = createAppleFoundationModelsLlmEngine(fakeBridge({ respond }))
    const chunks: unknown[] = []
    for await (const chunk of engine.stream([{ role: 'user', content: 'hello' }], { modelId: 'apple-fm' })) chunks.push(chunk)
    expect(contents(chunks)).toEqual(['echo: user: hello'])
    expect(respond).toHaveBeenCalledWith({ prompt: 'user: hello' })
  })

  it('prepare and unload are no-ops (OS-managed residency)', async () => {
    const engine = createAppleFoundationModelsLlmEngine(fakeBridge())
    await expect(engine.prepare('apple-fm')).resolves.toBeUndefined()
    await expect(engine.unload()).resolves.toBeUndefined()
  })

  it('estimateMemory reports null (no app-visible resident-memory figure)', () => {
    const engine = createAppleFoundationModelsLlmEngine(fakeBridge())
    expect(engine.estimateMemory('apple-fm', 8192)).toBeNull()
  })

  it('reports unavailable (not a throw) when the bridge itself fails', async () => {
    const engine = createAppleFoundationModelsLlmEngine(fakeBridge({ availability: vi.fn(async () => { throw new Error('IPC down') }) }))
    await expect(engine.availability()).resolves.toEqual({ state: 'unavailable', managedBySystem: true, reason: 'IPC down' })
  })
})

describe('createAppleFoundationModelsLlmEngine over the Mac speech helper (streaming bridge)', () => {
  type GenerateOptions = Parameters<NonNullable<AppleFoundationModelsBridge['generate']>>[0]

  function streamingBridge(run: (options: GenerateOptions, onToken: (text: string) => void) => Promise<{ text: string; cancelled?: boolean }>) {
    const generate = vi.fn(run)
    const cancel = vi.fn(async () => undefined)
    return { generate, cancel, bridge: fakeBridge({ generate, cancel }) }
  }

  it('streams growing events then the final one, system messages as instructions', async () => {
    const { bridge, generate } = streamingBridge(async (_options, onToken) => {
      onToken('Hel')
      onToken('lo.')
      return { text: 'Hello.' }
    })
    const engine = createAppleFoundationModelsLlmEngine(bridge)
    const chunks: unknown[] = []
    for await (const chunk of engine.stream(
      [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'hi' }],
      { modelId: 'apple-fm', temperature: 0.3, maxTokens: 100 },
    )) chunks.push(chunk)
    expect(contents(chunks)).toEqual(['Hel', 'Hello.', 'Hello.'])
    expect(at(generate.mock.calls, 0)[0]).toMatchObject({ prompt: 'user: hi', instructions: 'Be brief.', temperature: 0.3, maxTokens: 100 })
    expect(at(generate.mock.calls, 0)[0].id).toMatch(/^apple-fm-/)
    expect(bridge.respond).not.toHaveBeenCalled()
  })

  it('yields tokens as they arrive, before the generation finishes', async () => {
    let finish: (value: { text: string }) => void = () => undefined
    let emit: (text: string) => void = () => undefined
    const { bridge } = streamingBridge((_options, onToken) => {
      emit = onToken
      return new Promise((resolve) => { finish = resolve })
    })
    const iterator = createAppleFoundationModelsLlmEngine(bridge).stream([{ role: 'user', content: 'hi' }], { modelId: 'apple-fm' })[Symbol.asyncIterator]()
    const first = iterator.next()
    await vi.waitFor(() => expect(typeof emit).toBe('function'))
    emit('Early')
    await expect(first).resolves.toEqual({ done: false, value: expect.objectContaining({ content: 'Early' }) })
    finish({ text: 'Early' })
    await expect(iterator.next()).resolves.toEqual({ done: false, value: expect.objectContaining({ content: 'Early' }) })
  })

  it('surfaces a generation error (e.g. Apple Intelligence off) instead of an empty answer', async () => {
    // What the preload invoke wrapper delivers for an AppleFoundationModelsError throw in main.
    const { bridge } = streamingBridge(async () => { throw Object.assign(new Error('Turn on Apple Intelligence in Settings to use the on-device model.'), { name: 'AppleFoundationModelsError', code: 'appleIntelligenceNotEnabled' }) })
    const engine = createAppleFoundationModelsLlmEngine(bridge)
    const consume = async () => { for await (const _chunk of engine.stream([{ role: 'user', content: 'hi' }], { modelId: 'apple-fm' })) { /* drain */ } }
    await expect(consume()).rejects.toMatchObject({ message: 'Turn on Apple Intelligence in Settings to use the on-device model.', code: 'appleIntelligenceNotEnabled' })
  })

  it('abort cancels the helper generation and ends the stream with an AbortError', async () => {
    const controller = new AbortController()
    let emit: (text: string) => void = () => undefined
    let finish: (value: { text: string; cancelled?: boolean }) => void = () => undefined
    const { bridge, cancel } = streamingBridge((_options, onToken) => {
      emit = onToken
      return new Promise((resolve) => { finish = resolve })
    })
    cancel.mockImplementation(async () => { finish({ text: 'Part', cancelled: true }) })
    const engine = createAppleFoundationModelsLlmEngine(bridge)
    const chunks: unknown[] = []
    const consume = (async () => {
      for await (const chunk of engine.stream([{ role: 'user', content: 'hi' }], { modelId: 'apple-fm', signal: controller.signal })) {
        chunks.push(chunk)
        controller.abort()
      }
    })()
    await vi.waitFor(() => expect(typeof emit).toBe('function'))
    emit('Part')
    await expect(consume).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancel).toHaveBeenCalledWith(expect.stringMatching(/^apple-fm-/))
    expect(contents(chunks)).toEqual(['Part'])
  })

  it('an already-aborted signal never starts a generation', async () => {
    const controller = new AbortController()
    controller.abort()
    const { bridge, generate } = streamingBridge(async () => ({ text: 'x' }))
    const consume = async () => { for await (const _chunk of createAppleFoundationModelsLlmEngine(bridge).stream([{ role: 'user', content: 'hi' }], { modelId: 'apple-fm', signal: controller.signal })) { /* drain */ } }
    await expect(consume()).rejects.toMatchObject({ name: 'AbortError' })
    expect(generate).not.toHaveBeenCalled()
  })
})
