// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isTransientConnectivitySyncError } from './lanAutoSyncTriggers'

describe('isTransientConnectivitySyncError', () => {
  it('is true only for the transient class, whatever the message says', () => {
    expect(isTransientConnectivitySyncError({ errorClass: 'transient' })).toBe(true)
  })

  it('is false for every other class and for an event with no class, even one whose text names a timeout', () => {
    for (const errorClass of ['security', 'conflict', 'pairing', 'other', undefined] as const) {
      expect(isTransientConnectivitySyncError({ errorClass, message: 'Timed out reaching the sync peer' } as never)).toBe(false)
    }
  })
})
