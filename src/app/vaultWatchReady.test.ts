import { describe, expect, it } from 'vitest'
import { clearVaultWatchReady, isVaultWatchReady, markVaultWatchReady, subscribeVaultWatchReady } from './vaultWatchReady'

describe('vaultWatchReady', () => {
  it('marks a path ready once and clears it', () => {
    const path = `/tmp/vault-watch-ready-${Date.now()}`
    let notices = 0
    const stop = subscribeVaultWatchReady(() => { notices += 1 })
    expect(isVaultWatchReady(path)).toBe(false)
    markVaultWatchReady(path)
    markVaultWatchReady(path)
    expect(isVaultWatchReady(path)).toBe(true)
    expect(notices).toBe(1)
    clearVaultWatchReady(path)
    clearVaultWatchReady(path)
    expect(isVaultWatchReady(path)).toBe(false)
    expect(notices).toBe(2)
    stop()
  })
})
