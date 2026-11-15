import { describe, expect, it, vi } from 'vitest'
import { createRemoteSyncConfigState } from './remoteSyncConfigState'

type Cmd = { command: 'set_remote_sync_config'; remoteUrl?: string; remoteToken?: string }
const configA: Cmd = { command: 'set_remote_sync_config', remoteUrl: 'https://example.com/a.git', remoteToken: 'tok-a' }
const configB: Cmd = { command: 'set_remote_sync_config', remoteUrl: 'https://example.com/b.git', remoteToken: 'tok-b' }

describe('remoteSyncConfigState', () => {
  it('replays each vault\'s config only into that vault\'s helper context', () => {
    const state = createRemoteSyncConfigState<Cmd>()
    state.set(configA, '/vaults/A')
    expect(state.commandFor('/vaults/A')).toEqual(configA)
    expect(state.commandFor('/vaults/B')).toBeNull()
    expect(state.enabledFor('/vaults/B')).toBe(false)
  })

  it('keeps one config per mounted vault (two vaults relay at once, each with its own token)', () => {
    const state = createRemoteSyncConfigState<Cmd>()
    state.set(configA, '/vaults/A')
    state.set(configB, '/vaults/B')
    expect(state.commandFor('/vaults/A')).toEqual(configA)
    expect(state.commandFor('/vaults/B')).toEqual(configB)
    expect(state.repos().sort()).toEqual(['/vaults/A', '/vaults/B'])
  })

  it('forgets a vault\'s config (and its push timer) when the vault is unmounted', () => {
    const onCleared = vi.fn()
    const state = createRemoteSyncConfigState<Cmd>({ onCleared })
    state.set(configA, '/vaults/A')
    state.set(configB, '/vaults/B')
    state.forget('/vaults/B')
    expect(onCleared).toHaveBeenCalledExactlyOnceWith('/vaults/B')
    // Re-mounting does not resurrect B's token: the renderer must re-send it.
    expect(state.commandFor('/vaults/B')).toBeNull()
    expect(state.commandFor('/vaults/A')).toEqual(configA)
  })

  it('an empty URL disables remote sync for that vault', () => {
    const onCleared = vi.fn()
    const state = createRemoteSyncConfigState<Cmd>({ onCleared })
    state.set(configA, '/vaults/A')
    state.set({ command: 'set_remote_sync_config', remoteUrl: '' }, '/vaults/A')
    expect(state.commandFor('/vaults/A')).toBeNull()
    expect(onCleared).toHaveBeenCalledTimes(1)
  })
})
