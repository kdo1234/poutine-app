import { afterEach, describe, expect, it, vi } from 'vitest'
import { panelSaveHold, resetPanelSaveHoldsForTest, setPanelSaveHold } from './panelSaveHold'

describe('panelSaveHold', () => {
  afterEach(() => resetPanelSaveHoldsForTest())

  it('keeps one hold per panel id and clears it with null', () => {
    setPanelSaveHold('task:one', { status: 'saving' })
    setPanelSaveHold('task:two', { status: 'failed', reason: 'disk full', retry: vi.fn(), closeAnyway: vi.fn() })
    expect(panelSaveHold('task:one')).toEqual({ status: 'saving' })
    expect(panelSaveHold('task:two')).toMatchObject({ status: 'failed', reason: 'disk full' })
    setPanelSaveHold('task:one', null)
    expect(panelSaveHold('task:one')).toBeUndefined()
    expect(panelSaveHold('task:two')).toBeDefined()
  })
})
