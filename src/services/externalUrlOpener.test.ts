import { afterEach, describe, expect, it, vi } from 'vitest'
import { openExternalUrl } from './externalUrlOpener'

function stubWindowOpen() {
  const open = vi.fn(() => null)
  vi.stubGlobal('window', { open })
  return open
}

describe('openExternalUrl', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('opens an allowlisted URL as a new window, never in the app window', () => {
    const open = stubWindowOpen()
    expect(openExternalUrl('https://example.com/a')).toBe(true)
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
  })

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'https://user:pw@example.com/', '', 42])('refuses %s', (raw) => {
    const open = stubWindowOpen()
    expect(openExternalUrl(raw)).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })
})
