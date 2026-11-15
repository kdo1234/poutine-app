import { describe, expect, it, vi } from 'vitest'
import { quarantineAttributeValue, quarantineDownload } from './downloadQuarantine'

describe('download quarantine (SC8)', () => {
  it('writes com.apple.quarantine with the time and Poutine as the agent', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }))
    const now = new Date('2026-10-24T12:00:00Z')
    await quarantineDownload('/dl/a.zip', { platform: 'darwin', run, now })
    expect(run).toHaveBeenCalledWith('/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantineAttributeValue(now), '/dl/a.zip'])
    expect(quarantineAttributeValue(now)).toBe(`0083;${(Date.parse('2026-10-24T12:00:00Z') / 1000).toString(16)};Poutine;`)
  })

  it('fails loudly when xattr fails, and does nothing off macOS', async () => {
    const failing = vi.fn(async () => ({ code: 1, stdout: '', stderr: 'denied' }))
    await expect(quarantineDownload('/dl/a.zip', { platform: 'darwin', run: failing })).rejects.toThrow(/denied/u)
    const run = vi.fn()
    await quarantineDownload('/dl/a.zip', { platform: 'linux', run })
    expect(run).not.toHaveBeenCalled()
  })
})
