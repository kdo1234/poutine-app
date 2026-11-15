import { describe, expect, it } from 'vitest'
import { countShellBags } from './shell-bag-count.mjs'

const bag = (names) => `const x = f({ ${names.join(', ')} })\n`

describe('countShellBags', () => {
  it('counts handler-named entries of an object literal with six or more', () => {
    const r = countShellBags(bag(['openA', 'closeB', 'saveC', 'handleD', 'toggleE', 'runF', 'label']))
    expect(r).toMatchObject({ total: 6, actions: 6, setters: 0 })
    expect(r.bags).toHaveLength(1)
  })
  it('ignores a literal with fewer than six handler entries', () => {
    expect(countShellBags(bag(['openA', 'closeB', 'saveC', 'handleD', 'toggleE', 'label'])).total).toBe(0)
  })
  it('splits setters from actions and reads assignments and methods', () => {
    const r = countShellBags('f({ setA, setB: x, openC: () => 1, closeD() {}, saveE, handleF })')
    expect(r).toMatchObject({ total: 6, actions: 4, setters: 2 })
  })
  it('leaves the allowlisted owners out of the total', () => {
    const r = countShellBags(bag(['openA', 'closeB', 'saveC', 'handleD', 'toggleE', 'runF', 'setRecoveryMessage', 'vaultOpsRef']))
    expect(r).toMatchObject({ total: 6, allowed: 1 })
  })
  it('allowlists the persistence owner saveObjectMutation with its saveManyObjectMutations sibling', () => {
    const r = countShellBags(bag(['openA', 'closeB', 'saveC', 'handleD', 'toggleE', 'runF', 'saveObjectMutation', 'saveManyObjectMutations']))
    expect(r).toMatchObject({ total: 6, allowed: 2 })
  })
  it('allowlists the notice sinks, the owner input callbacks and the late-bound layout port', () => {
    const owners = ['showDeleteBlocked', 'showServerConnectionError', 'showChatResponseNotification', 'onLockSettingsLoaded', 'onPrimaryCopy', 'onIncomingWorkspaceObjects', 'applySavedTabLayoutRef']
    const r = countShellBags(bag(['openA', 'closeB', 'saveC', 'handleD', 'toggleE', 'runF', ...owners]))
    expect(r).toMatchObject({ total: 6, allowed: 7 })
  })
  it('allowlists the ports object, the model request runners and the vault-change reset callback', () => {
    const owners = ['deleteSeries', 'runChatTaskExtractionRequest', 'runNaturalTaskCreationRequest', 'resetListPanelState']
    const r = countShellBags(bag(['openA', 'closeB', 'saveC', 'handleD', 'toggleE', 'runF', ...owners]))
    expect(r).toMatchObject({ total: 6, allowed: 4 })
  })
  it('counts nested literals separately', () => {
    const inner = '{ openA, openB, openC, openD, openE, openF }'
    expect(countShellBags(`f({ k: ${inner}, openG: 1 })`).total).toBe(6)
  })
  it('counts a ref that holds a handler', () => {
    const r = countShellBags(bag(['openA', 'closeB', 'saveC', 'handleD', 'toggleE', 'saveAllDirtyRef']))
    expect(r.total).toBe(6)
  })
  it('leaves the named value refs out', () => {
    const r = countShellBags(bag(['openA', 'closeB', 'saveC', 'handleD', 'toggleE', 'runF', 'openPanelMenuTimerRef']))
    expect(r).toMatchObject({ total: 6, allowed: 1 })
  })
  it('skips an object literal passed to a register*Actions call', () => {
    expect(countShellBags('registerChatActions(a, { openA, closeB, saveC, handleD, toggleE, runF, showG })').total).toBe(0)
    expect(countShellBags('f(a, { openA, closeB, saveC, handleD, toggleE, runF, showG })').total).toBe(7)
  })
})

describe('countShellBags spread objects', () => {
  const ports = 'const ports = { openA: () => 1, closeB: () => 2, saveC: () => 3 }\n'
  it('counts the handler-named keys of a spread local object literal', () => {
    const r = countShellBags(`${ports}f({ ...ports, handleD, toggleE, runF })`)
    expect(r).toMatchObject({ total: 6, actions: 6 })
  })
  it('leaves a spread of an unknown object uncounted', () => {
    expect(countShellBags('f({ ...other, handleD, toggleE, runF, openA, closeB })').total).toBe(0)
  })
})
