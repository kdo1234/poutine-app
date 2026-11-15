import { describe, expect, it } from 'vitest'
import { closedTabLimit, makeTabNavigationStore } from './tabNavigationHistory'
import type { WorkspacePanel } from './types'

const note = (n: number): WorkspacePanel => ({ id: `note:${n}`, vaultId: 'v', type: 'note', noteId: `note_${n}` })
const list: WorkspacePanel = { id: 'list:tasks', vaultId: 'v', type: 'list', section: 'tasks' }

describe('per-tab back and forward (F12)', () => {
  it('goes back and forward across replacements, and a new replacement clears forward', () => {
    const store = makeTabNavigationStore()
    store.recordReplace(note(1), 'note:2')
    store.recordReplace(note(2), 'note:3')
    expect(store.canStep('back', 'note:3')).toBe(true)
    expect(store.canStep('forward', 'note:3')).toBe(false)
    expect(store.step('back', note(3))?.id).toBe('note:2')
    expect(store.step('back', note(2))?.id).toBe('note:1')
    expect(store.step('back', note(1))).toBeUndefined()
    expect(store.step('forward', note(1))?.id).toBe('note:2')
    store.recordReplace(note(2), 'note:9')
    expect(store.canStep('forward', 'note:9')).toBe(false)
    expect(store.step('back', note(9))?.id).toBe('note:2')
  })

  it('keeps each tab\'s history apart and ignores lists', () => {
    const store = makeTabNavigationStore()
    store.recordReplace(note(1), 'note:2')
    store.recordReplace(list, 'note:5')
    expect(store.canStep('back', 'note:5')).toBe(false)
    expect(store.step('back', note(7))).toBeUndefined()
    expect(store.step('back', note(2))?.id).toBe('note:1')
  })
})

describe('the closed-tab stack (F12)', () => {
  it('pops the latest closed panel that is not open again, and is bounded', () => {
    const store = makeTabNavigationStore()
    store.recordClosed([note(1), note(2), list])
    expect(store.popClosed(new Set(['note:2']))?.id).toBe('note:1')
    expect(store.popClosed(new Set())?.id).toBe('note:2')
    expect(store.popClosed(new Set())).toBeUndefined()
    store.recordClosed(Array.from({ length: closedTabLimit + 5 }, (_, i) => note(i)))
    let count = 0
    while (store.popClosed(new Set())) count += 1
    expect(count).toBe(closedTabLimit)
  })
})
