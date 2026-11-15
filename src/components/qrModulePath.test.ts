import { describe, expect, it } from 'vitest'
import { QUIET_ZONE_MODULES, qrModulePath } from './qrModulePath'

describe('qrModulePath', () => {
  it('draws each run of dark modules as one rectangle offset by the quiet zone', () => {
    const q = QUIET_ZONE_MODULES
    expect(qrModulePath(['10', '11'])).toBe(`M${q} ${q}h1v1h-1zM${q} ${q + 1}h2v1h-2z`)
  })

  it('returns nothing for a malformed matrix', () => {
    expect(qrModulePath([])).toBe('')
    expect(qrModulePath(['101', '10'])).toBe('')
    expect(qrModulePath(['1x', '11'])).toBe('')
  })
})
