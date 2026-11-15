// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { syncErrorClasses } from '../platform/nativeContracts.generated'
import { isPairingSyncFailure, isSecuritySyncFailure, isTransientSyncFailure, syncErrorClass } from './syncErrors'

describe('syncErrorClass', () => {
  it('reads the class code of an event or an error and nothing else', () => {
    for (const code of syncErrorClasses) expect(syncErrorClass({ kind: 'error', errorClass: code })).toBe(code)
    expect(syncErrorClass(Object.assign(new Error('x'), { errorClass: 'security' }))).toBe('security')
    expect(syncErrorClass({ kind: 'error', message: 'Connection refused' })).toBeUndefined()
    expect(syncErrorClass({ errorClass: 'bogus' })).toBeUndefined()
    expect(syncErrorClass('Connection refused')).toBeUndefined()
    expect(syncErrorClass(undefined)).toBeUndefined()
  })

  it('names the transient, pairing and security rules by class', () => {
    expect(isTransientSyncFailure({ errorClass: 'transient' })).toBe(true)
    expect(isTransientSyncFailure({ errorClass: 'security', message: 'Timed out' })).toBe(false)
    expect(isPairingSyncFailure({ errorClass: 'pairing' })).toBe(true)
    expect(isSecuritySyncFailure({ errorClass: 'security' })).toBe(true)
    expect(isSecuritySyncFailure({ errorClass: 'transient' })).toBe(false)
  })
})
