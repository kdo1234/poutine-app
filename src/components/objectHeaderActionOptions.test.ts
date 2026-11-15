// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { fileBackedObjectHeaderActions } from './objectHeaderActionOptions'

describe('fileBackedObjectHeaderActions', () => {
  it('header Save saves without invalidating the cached copy first (no reload races the write)', () => {
    const record = createBlankObjectRecord('routine')
    const order: string[] = []
    const save = vi.fn(() => { order.push('save') })
    const invalidate = vi.fn(() => { order.push('invalidate') })
    const options = fileBackedObjectHeaderActions(
      'routine', record, 'Schedule', { dirty: true, valid: true }, true, true,
      () => 'routine/x.toml', vi.fn(), save, invalidate, vi.fn(), vi.fn(),
    )

    options.save?.()

    expect(order).toEqual(['save'])
  })

  it('calls a paper a Paper in its header id label (A3b)', () => {
    const options = fileBackedObjectHeaderActions('paper', createBlankObjectRecord('paper'), 'Standup', { dirty: false, valid: true }, true, true, () => 'paper/x.toml', vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn())
    expect(options.objectId?.label).toBe('Paper')
  })
})
