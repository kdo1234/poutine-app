import { describe, expect, it, vi } from 'vitest'
import { emptyLanConflictList, helperRequestRetry, lanConflictList, requestWhenHelperRuns, requestWithHelperRetries } from './lanSyncHelperRequest'

function failingAttempt() {
  return vi.fn(async () => { throw new Error('LAN sync helper did not return paired devices in time.') })
}

describe('requestWithHelperRetries', () => {
  it('retries a timed-out request while the helper is configured (a respawned helper may answer)', async () => {
    const attempt = failingAttempt()
    await expect(requestWithHelperRetries({ retry: { ...helperRequestRetry, baseMs: 0 }, helperConfigured: () => true, attempt, fallbackError: () => new Error('x') }))
      .rejects.toThrow('did not return paired devices in time')
    expect(attempt).toHaveBeenCalledTimes(3)
  })

  it('returns the first answer', async () => {
    const attempt = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(['peer'])
    await expect(requestWithHelperRetries({ retry: { ...helperRequestRetry, baseMs: 0 }, helperConfigured: () => true, attempt, fallbackError: () => new Error('x') }))
      .resolves.toEqual(['peer'])
    expect(attempt).toHaveBeenCalledTimes(2)
  })

  it('does not retry while the helper is unconfigured: the command never reached a helper', async () => {
    const attempt = failingAttempt()
    await expect(requestWithHelperRetries({ retry: { ...helperRequestRetry, baseMs: 0 }, helperConfigured: () => false, attempt, fallbackError: () => new Error('x') }))
      .rejects.toThrow('did not return paired devices in time')
    expect(attempt).toHaveBeenCalledTimes(1)
  })

  it('keeps retrying once the renderer configures the helper during the first attempt', async () => {
    let configured = false
    const attempt = vi.fn(async () => { configured = true; throw new Error('timeout') })
    await expect(requestWithHelperRetries({ retry: { ...helperRequestRetry, baseMs: 0 }, helperConfigured: () => configured, attempt, fallbackError: () => new Error('x') }))
      .rejects.toThrow('timeout')
    expect(attempt).toHaveBeenCalledTimes(3)
  })
})

describe('requestWhenHelperRuns', () => {
  const answer = () => vi.fn(async () => 'conflicts')

  it('answers at once with the identity message when the device has no sync identity, without sending', async () => {
    const request = answer()
    await expect(requestWhenHelperRuns({ configured: () => false, hasIdentity: () => false }, request)).rejects.toThrow(/no sync identity yet/)
    expect(request).not.toHaveBeenCalled()
  })

  it('sends while configure is pending: the identity exists and the request waits for the helper', async () => {
    const request = answer()
    await expect(requestWhenHelperRuns({ configured: () => false, hasIdentity: () => true }, request)).resolves.toBe('conflicts')
    expect(request).toHaveBeenCalledOnce()
  })

  it('sends once the helper is configured', async () => {
    await expect(requestWhenHelperRuns({ configured: () => true, hasIdentity: () => false }, answer())).resolves.toBe('conflicts')
  })
})

describe('lanConflictList', () => {
  it('answers the empty list at once when LAN sync is off, without asking the helper', async () => {
    let asked = false
    const load = () => {
      asked = true
      return new Promise<typeof emptyLanConflictList>(() => undefined)
    }
    await expect(lanConflictList(false, load)).resolves.toEqual(emptyLanConflictList)
    expect(asked).toBe(false)
  })

  it('asks the helper when LAN sync is on', async () => {
    const load = vi.fn(async () => emptyLanConflictList)
    await expect(lanConflictList(true, load)).resolves.toEqual(emptyLanConflictList)
    expect(load).toHaveBeenCalledOnce()
  })
})
