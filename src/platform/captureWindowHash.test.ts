import { describe, expect, it } from 'vitest'
import { captureWindowHash, parseCaptureWindowHash } from './captureWindowHash'

describe('captureWindowHash', () => {
  it('round-trips the mode and side', () => {
    for (const mode of ['photo', 'document'] as const) for (const side of ['left', 'right'] as const) {
      expect(parseCaptureWindowHash(captureWindowHash({ mode, side }))).toEqual({ mode, side })
    }
  })
  it('is null for any other hash', () => {
    expect(parseCaptureWindowHash('')).toBeNull()
    expect(parseCaptureWindowHash('#/notes')).toBeNull()
  })
})
