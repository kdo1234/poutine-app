// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PoutineListeningPlayerPluginContract } from '../../platform/nativeContracts.generated'
import { createListeningPlayerNative, idleListeningPlayerState, ListeningAudioSessionBusyError, type ListeningPlayerState } from './listeningPlayerNative'
import type { ListeningProgram } from './types'

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn(() => ({})),
}))

const program = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'sampleProgram.json'), 'utf8')) as ListeningProgram
const playing: ListeningPlayerState = { ...idleListeningPlayerState, status: 'playing', programId: program.id, chapterCount: 2 }

function fakePlugin() {
  const remove = vi.fn()
  const plugin = {
    load: vi.fn(async () => playing),
    command: vi.fn(async () => playing),
    setSpeed: vi.fn(async () => playing),
    state: vi.fn(async () => playing),
    drainEvents: vi.fn(async () => ({ events: [] as unknown[] })),
    unload: vi.fn(async () => idleListeningPlayerState),
    addListener: vi.fn(async () => ({ remove })),
  }
  return { plugin, remove, contract: plugin as unknown as PoutineListeningPlayerPluginContract }
}

describe('listening player native bridge', () => {
  let fake: ReturnType<typeof fakePlugin>

  beforeEach(() => {
    fake = fakePlugin()
  })

  it('is a no-op reporting idle where the native plugin is missing (web, Electron)', async () => {
    const player = createListeningPlayerNative(fake.contract, () => false)
    expect(player.isAvailable()).toBe(false)
    await expect(player.load(program)).resolves.toEqual(idleListeningPlayerState)
    await expect(player.command('nextTrack')).resolves.toEqual(idleListeningPlayerState)
    await expect(player.setSpeed(1.5)).resolves.toEqual(idleListeningPlayerState)
    await expect(player.state()).resolves.toEqual(idleListeningPlayerState)
    await expect(player.unload()).resolves.toEqual(idleListeningPlayerState)
    await expect(player.drainEvents()).resolves.toEqual([])
    const unsubscribe = await player.onStateChange(() => undefined)
    unsubscribe()
    for (const method of Object.values(fake.plugin)) expect(method).not.toHaveBeenCalled()
  })

  it('the default export falls back on the web', async () => {
    const { ListeningPlayer } = await import('./listeningPlayerNative')
    expect(ListeningPlayer.isAvailable()).toBe(false)
    await expect(ListeningPlayer.drainEvents()).resolves.toEqual([])
  })

  it('loads with the bundled learn-audio folder and autoplay by default', async () => {
    const player = createListeningPlayerNative(fake.contract, () => true)
    await expect(player.load(program)).resolves.toEqual(playing)
    expect(fake.plugin.load).toHaveBeenCalledWith({ program, audioBaseUrl: 'learn-audio', autoplay: true })
    const resume = { programId: program.id, chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0 }
    await player.load(program, 'file:///tmp/audio', { autoplay: false, resume })
    expect(fake.plugin.load).toHaveBeenLastCalledWith({ program, audioBaseUrl: 'file:///tmp/audio', autoplay: false, resume })
  })

  it('forwards commands and speed', async () => {
    const player = createListeningPlayerNative(fake.contract, () => true)
    await player.command('gotIt')
    await player.setSpeed(1.25)
    expect(fake.plugin.command).toHaveBeenCalledWith({ name: 'gotIt' })
    expect(fake.plugin.setSpeed).toHaveBeenCalledWith({ rate: 1.25 })
  })

  it('turns the plugin refusing a play while Poutine records into a typed error', async () => {
    const busy = Object.assign(new Error('Poutine is recording. Stop the recording to listen.'), { code: 'AUDIO_SESSION_BUSY' })
    fake.plugin.load.mockRejectedValueOnce(busy)
    fake.plugin.command.mockRejectedValueOnce(busy)
    const player = createListeningPlayerNative(fake.contract, () => true)
    await expect(player.load(program)).rejects.toBeInstanceOf(ListeningAudioSessionBusyError)
    const refused = await player.command('play').catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(ListeningAudioSessionBusyError)
    expect((refused as ListeningAudioSessionBusyError).message).toBe('Poutine is recording. Stop the recording to listen.')
    // Any other failure is passed on as it is.
    const other = new Error('Invalid listening program')
    fake.plugin.load.mockRejectedValueOnce(other)
    await expect(player.load(program)).rejects.toBe(other)
  })

  it('drains events, dropping anything that is not a listening event', async () => {
    const events = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'sampleEvents.json'), 'utf8')) as unknown[]
    fake.plugin.drainEvents.mockResolvedValueOnce({ events: [...events, { id: 'x', at: 'y', type: 'mystery' }, null, 'junk'] })
    const player = createListeningPlayerNative(fake.contract, () => true)
    await expect(player.drainEvents()).resolves.toEqual(events)
  })

  it('subscribes to state changes and unsubscribes', async () => {
    const player = createListeningPlayerNative(fake.contract, () => true)
    const listener = vi.fn()
    const unsubscribe = await player.onStateChange(listener)
    expect(fake.plugin.addListener).toHaveBeenCalledWith('stateChange', listener)
    unsubscribe()
    expect(fake.remove).toHaveBeenCalledTimes(1)
  })
})
