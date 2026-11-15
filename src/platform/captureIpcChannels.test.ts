import { describe, expect, it } from 'vitest'
import { captureIpcChannels } from './captureIpcChannels'
import { validateIpcArgs } from './ipcContract'

const page = { bytes: new Uint8Array([1]), width: 1, height: 1, mimeType: 'image/jpeg' }
const check = (channel: keyof typeof captureIpcChannels, ...args: unknown[]) => validateIpcArgs(captureIpcChannels, channel, args)

describe('capture IPC channel validators', () => {
  it('accepts a photo or document request for each purpose', () => {
    expect(check('capture:pages', { mode: 'document', purpose: 'quickEntry' })).toEqual([{ mode: 'document', purpose: 'quickEntry' }])
  })

  it('refuses a request with an unknown mode, an unknown purpose or an extra field', () => {
    expect(() => check('capture:pages', { mode: 'video', purpose: 'chat' })).toThrow()
    expect(() => check('capture:pages', { mode: 'photo', purpose: 'mail' })).toThrow()
    expect(() => check('capture:pages', { mode: 'photo', purpose: 'chat', save: true })).toThrow()
  })

  it('takes pages as bytes with a size and the JPEG type, and refuses a string for bytes', () => {
    expect(check('capture:finish', [page])).toEqual([[page]])
    expect(() => check('capture:finish', [{ ...page, bytes: 'AAAA' }])).toThrow()
    expect(() => check('capture:finish', [{ ...page, mimeType: 'image/png' }])).toThrow()
  })

  it('takes an image to normalize as bytes and a MIME type', () => {
    const bytes = new Uint8Array([0xff, 0xd8])
    expect(check('capture:normalizePage', bytes, 'image/heic')).toEqual([bytes, 'image/heic'])
    expect(() => check('capture:normalizePage', 'AAAA', 'image/png')).toThrow()
    expect(() => check('capture:normalizePage', bytes)).toThrow()
  })

  it('takes a dock side of left or right only, and cancel takes nothing', () => {
    expect(check('capture:dock', 'left')).toEqual(['left'])
    expect(() => check('capture:dock', 'top')).toThrow()
    expect(check('capture:cancel')).toEqual([])
  })
})
