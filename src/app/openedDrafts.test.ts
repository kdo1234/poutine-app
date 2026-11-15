import { describe, expect, it, vi } from 'vitest'
import { forgetOpenedDraft, openDraftRecord, openedDraftRecord } from './openedDrafts'
import { createBlankObjectRecord } from '../domain/objectCreation'

describe('openedDrafts', () => {
  it('remembers the opened record until forgotten', () => {
    const record = createBlankObjectRecord('team', { id: 'team_aaaa1111' })
    openDraftRecord(record, {}, vi.fn(), vi.fn())
    expect(openedDraftRecord('team', record.id)).toBe(record)
    forgetOpenedDraft(record.id)
    expect(openedDraftRecord('team', record.id)).toBeUndefined()
  })
  it('typed name becomes a draft, and nothing typed patches nothing', () => {
    const record = createBlankObjectRecord('team', { id: 'team_bbbb2222' })
    const patch = vi.fn()
    const open = vi.fn()
    openDraftRecord(record, {}, patch, open)
    expect(patch).not.toHaveBeenCalled()
    openDraftRecord(record, { name: 'Core' }, patch, open)
    expect(patch).toHaveBeenCalledWith(record.id, { name: 'Core' })
    expect(open).toHaveBeenCalledTimes(2)
    forgetOpenedDraft(record.id)
  })
})
