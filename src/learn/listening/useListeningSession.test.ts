import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ListeningEventApplier } from './applyListeningEvents'
import { idleListeningPlayerState, type ListeningPlayerNative, type ListeningPlayerState } from './listeningPlayerNative'
import { emptyListeningState, type ListeningStateStore } from './listeningState'
import type { ListeningProgram } from './types'
import { useListeningSession } from './useListeningSession'

function setup() {
  let release: () => void = () => undefined
  let firstDrain = true
  const drainEvents = vi.fn(async () => {
    if (firstDrain) {
      firstDrain = false
      await new Promise<void>((resolve) => { release = resolve })
    }
    return []
  })
  const apply = vi.fn(async () => ({}))
  const player = {
    isAvailable: () => true,
    state: async () => idleListeningPlayerState,
    onStateChange: async () => () => undefined,
    drainEvents,
  } as unknown as ListeningPlayerNative
  const state = emptyListeningState()
  const store: ListeningStateStore = { load: () => state, save: () => undefined }
  const applier = { apply } as unknown as ListeningEventApplier
  return { player, store, applier, drainEvents, apply, release: () => release() }
}

describe('useListeningSession drain', () => {
  it('shares the drain the screen opened with, and a flush asked for meanwhile is done by that drain', async () => {
    const s = setup()
    const { result } = renderHook(() => useListeningSession({ player: s.player, store: s.store, applier: s.applier }))
    let plain!: Promise<void>
    let flushed!: Promise<void>
    act(() => {
      plain = result.current.drain()
      flushed = result.current.drain({ flush: true })
    })
    expect(s.drainEvents).toHaveBeenCalledTimes(1) // the open-screen drain is still running
    await act(async () => {
      s.release()
      await Promise.all([plain, flushed])
    })
    expect(s.drainEvents).toHaveBeenCalledTimes(1)
    expect(s.apply).toHaveBeenCalledTimes(1)
    expect(s.apply).toHaveBeenCalledWith([], { flushListened: true })
  })

  it('does not clear a walk loaded while a finished walk is still draining', async () => {
    const s = setup()
    const program: ListeningProgram = { format: 'poutine.listening_program.v1', id: 'walk_a', createdAt: '2026-01-01T00:00:00.000Z', chapters: [] }
    let stored = { ...emptyListeningState(), program }
    const save = vi.fn((next: typeof stored) => { stored = next })
    s.store.load = () => stored
    s.store.save = save
    let resolveState: (state: ListeningPlayerState) => void = () => undefined
    let listener: ((state: ListeningPlayerState) => void) | undefined
    s.player.state = () => new Promise((resolve) => { resolveState = resolve })
    s.player.onStateChange = async (next) => { listener = next; return () => undefined }
    renderHook(() => useListeningSession({ player: s.player, store: s.store, applier: s.applier }))
    await act(async () => { resolveState(idleListeningPlayerState) })
    await act(async () => { listener?.({ ...idleListeningPlayerState, status: 'finished', programId: 'walk_a' }) })
    await act(async () => { listener?.({ ...idleListeningPlayerState, status: 'playing', programId: 'walk_b' }) })
    await act(async () => { s.release() })
    expect(save).not.toHaveBeenCalled()
    expect(stored.program?.id).toBe('walk_a')
  })
})
