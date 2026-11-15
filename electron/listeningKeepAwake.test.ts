import { describe, expect, it, vi } from 'vitest'
import { createListeningKeepAwake, listeningKeepAwakeChannel, registerListeningKeepAwakeIpc } from './listeningKeepAwake'

function fakeBlocker() {
  let next = 1
  const active = new Set<number>()
  return {
    active,
    start: vi.fn(() => {
      const id = next++
      active.add(id)
      return id
    }),
    stop: vi.fn((id: number) => void active.delete(id)),
  }
}

describe('listening keep-awake', () => {
  it('holds one prevent-app-suspension blocker per window while playing and releases it on pause', () => {
    const blocker = fakeBlocker()
    const keepAwake = createListeningKeepAwake(blocker)
    keepAwake.set(1, true)
    keepAwake.set(1, true)
    expect(blocker.start).toHaveBeenCalledTimes(1)
    expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension')
    keepAwake.set(1, false)
    expect(blocker.active.size).toBe(0)
    keepAwake.set(1, false)
    expect(blocker.stop).toHaveBeenCalledTimes(1)
  })

  it('releases a window’s hold when the window is destroyed, and everything on dispose', async () => {
    const blocker = fakeBlocker()
    const keepAwake = createListeningKeepAwake(blocker)
    let handler: ((event: { sender: { id: number; once(event: 'destroyed', listener: () => void): void } }, ...args: unknown[]) => unknown) | null = null
    registerListeningKeepAwakeIpc({ handle: (channel, listener) => { if (channel === listeningKeepAwakeChannel) handler = listener as never } }, keepAwake)
    let destroyed: (() => void) | null = null
    const sender = { id: 7, once: (_event: 'destroyed', listener: () => void) => { destroyed = listener } }
    expect(await handler!({ sender }, true)).toEqual({ ok: true })
    expect(keepAwake.holders()).toEqual([7])
    destroyed!()
    expect(keepAwake.holders()).toEqual([])
    expect(blocker.active.size).toBe(0)

    keepAwake.set(8, true)
    keepAwake.dispose()
    expect(blocker.active.size).toBe(0)
  })

  it('treats anything but true as release', async () => {
    const blocker = fakeBlocker()
    const keepAwake = createListeningKeepAwake(blocker)
    let handler: ((event: { sender: { id: number } }, ...args: unknown[]) => unknown) | null = null
    registerListeningKeepAwakeIpc({ handle: (_channel, listener) => { handler = listener as never } }, keepAwake)
    await handler!({ sender: { id: 3 } }, true)
    await handler!({ sender: { id: 3 } }, 'yes')
    expect(blocker.active.size).toBe(0)
  })
})
