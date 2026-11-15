import { describe, expect, it, vi } from 'vitest'
import { createLanSyncSetUp } from './lanSyncSetUp'

describe('createLanSyncSetUp (KEYCHAIN-LAZY)', () => {
  it('reads the record until a priming command latches it, and runs the set-up once', () => {
    let primed = false
    const onSetUp = vi.fn()
    const setUp = createLanSyncSetUp({ readSetUp: () => primed, onSetUp })
    expect(setUp.isSetUp()).toBe(false)
    for (const command of ['set_auto_sync', 'reconnect_peers', 'list_conflicts'] as const) setUp.noteCommand({ command })
    setUp.noteCommand({ command: 'start_sync_transport', reason: 'auto' })
    expect(setUp.isSetUp()).toBe(false)
    expect(onSetUp).not.toHaveBeenCalled()
    setUp.noteCommand({ command: 'pair' })
    setUp.noteCommand({ command: 'scan' })
    expect(setUp.isSetUp()).toBe(true)
    expect(onSetUp).toHaveBeenCalledTimes(1)
    primed = true
    expect(createLanSyncSetUp({ readSetUp: () => primed, onSetUp }).isSetUp()).toBe(true)
  })
})
