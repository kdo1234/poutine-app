// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { speechSystemDownloadMessage } from './speechModelDownload'
import { permissionDeniedMessage } from './permissions'
import { quickCaptureStatusLabel, type QuickCaptureStatusRow } from './quickCaptureStatus'

const row = (patch: Partial<QuickCaptureStatusRow>): QuickCaptureStatusRow => ({
  target: 'task',
  state: 'pending',
  hasAudio: false,
  ...patch,
})

describe('quick capture row status', () => {
  it('says why a pending capture waits for its vault', () => {
    expect(quickCaptureStatusLabel(row({ notice: 'Waiting for “Work”: not reachable' }))).toBe('Waiting for “Work”: not reachable')
  })

  it('says where a capture went when its vault is gone', () => {
    expect(quickCaptureStatusLabel(row({ state: 'saved', notice: '“Old” is no longer on this device, so this was saved to the main vault.' })))
      .toBe('Saved as a task. “Old” is no longer on this device, so this was saved to the main vault.')
  })

  it('keeps the plain labels otherwise', () => {
    expect(quickCaptureStatusLabel(row({}))).toBe('Waiting to save')
    expect(quickCaptureStatusLabel(row({ hasAudio: true }))).toBe('Waiting to transcribe')
    expect(quickCaptureStatusLabel(row({ state: 'saved', target: 'source' }))).toBe('Saved as a link')
  })

  it('words a stored permission failure by its code, not by the stored text (S29b)', () => {
    expect(quickCaptureStatusLabel(row({ state: 'failed', lastError: 'old native words', lastErrorCode: 'permission-microphone' })))
      .toBe(`Not saved yet: ${permissionDeniedMessage('microphone', 'ios')} Or type your capture instead.`)
    expect(quickCaptureStatusLabel(row({ state: 'failed', lastError: 'old native words', lastErrorCode: 'out-of-space' })))
      .toBe('Not saved yet: Your iPhone is out of storage, so the capture could not be saved. Free some space, or type a shorter capture.')
    expect(quickCaptureStatusLabel(row({ state: 'failed', lastError: 'Capture x is not in the outbox.', lastErrorCode: 'unknown-capture' })))
      .toBe('Not saved yet: Capture x is not in the outbox.')
    expect(quickCaptureStatusLabel(row({ state: 'failed', lastError: 'Mic off', lastErrorCode: 'permission-camera' }))).toContain('Camera access is off')
    expect(quickCaptureStatusLabel(row({ state: 'failed', lastError: 'Out of storage.', lastErrorCode: 'something-else' }))).toBe('Not saved yet: Out of storage.')
    const kept = speechSystemDownloadMessage('phone', true)
    expect(quickCaptureStatusLabel(row({ state: 'failed', lastError: kept, lastErrorCode: 'asset-missing' }))).toBe(kept)
  })
})
