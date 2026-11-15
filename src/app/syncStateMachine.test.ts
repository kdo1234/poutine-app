import { describe, expect, it } from 'vitest'
import {
  SYNC_NOT_REACHABLE_MESSAGE,
  commandShouldClearVisibleError,
  isPairingBlockingStatus,
  syncCommandErrorMessage,
  syncStatusError,
  syncStatusWithErrorText,
  type SyncStatus,
} from './syncStateMachine'

const command = (name: string, reason?: string) => ({ command: name, ...(reason ? { reason } : {}) }) as Parameters<typeof commandShouldClearVisibleError>[0]

describe('syncStateMachine (TQ4)', () => {
  it('turns a helper reason into a message, naming a missing peer the same way every time', () => {
    expect(syncCommandErrorMessage(undefined)).toBe('Sync helper is unavailable.')
    expect(syncCommandErrorMessage('device not connected', 'transient')).toBe(SYNC_NOT_REACHABLE_MESSAGE)
    expect(syncCommandErrorMessage('device not connected')).toBe('device not connected')
    expect(syncCommandErrorMessage('disk full')).toBe('disk full')
  })

  it('an automatic transport start never clears the error the user is looking at', () => {
    expect(commandShouldClearVisibleError(command('start_sync_transport', 'focus'))).toBe(false)
    expect(commandShouldClearVisibleError(command('start_sync_transport', 'manual'))).toBe(true)
    expect(commandShouldClearVisibleError(command('sync'))).toBe(true)
  })

  it('a pairing failure blocks by its class; an unrelated error or a pairing-looking text does not', () => {
    expect(isPairingBlockingStatus({ kind: 'error', message: 'Wrong pairing codes', errorClass: 'pairing' })).toBe(true)
    expect(isPairingBlockingStatus({ kind: 'error', message: 'disk full', errorClass: 'other' })).toBe(false)
    expect(isPairingBlockingStatus({ kind: 'error', message: 'Pairing code expired. Try again.' })).toBe(false)
  })
})

describe('sync status error text', () => {
  it('only an error status has visible error text', () => {
    expect(syncStatusError({ kind: 'error', message: 'boom' })).toBe('boom')
    for (const kind of ['idle', 'progress', 'success'] as const) expect(syncStatusError({ kind, message: 'x' })).toBe('')
  })

  it('a panel message becomes the error status; clearing resets an error status and leaves any other', () => {
    expect(syncStatusWithErrorText({ kind: 'progress', message: 'Syncing' }, 'bad')).toEqual({ kind: 'error', message: 'bad' })
    expect(syncStatusWithErrorText({ kind: 'error', message: 'bad' }, '')).toEqual({ kind: 'idle', message: '' })
    const progress = { kind: 'progress', message: 'Syncing' } as const
    expect(syncStatusWithErrorText(progress, '')).toBe(progress)
  })
})

describe('SyncStatus kinds', () => {
  it('allows errorClass, advertiseFailure and phase only on the kind that uses them', () => {
    const ok: SyncStatus[] = [
      { kind: 'error', message: 'x', errorClass: 'pairing', advertiseFailure: true },
      { kind: 'progress', message: 'x', phase: 'syncing' },
    ]
    // @ts-expect-error a success status has no error class
    const successWithClass: SyncStatus = { kind: 'success', message: 'x', errorClass: 'pairing' }
    // @ts-expect-error a progress status is not an advertise failure
    const progressWithFailure: SyncStatus = { kind: 'progress', message: 'x', advertiseFailure: true }
    // @ts-expect-error an error status has no sync phase
    const errorWithPhase: SyncStatus = { kind: 'error', message: 'x', phase: 'syncing' }
    expect([ok.length, successWithClass.kind, progressWithFailure.kind, errorWithPhase.kind]).toEqual([2, 'success', 'progress', 'error'])
  })
})
