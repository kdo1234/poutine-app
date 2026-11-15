import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/remote-image/url-policy.json' with { type: 'json' }
import { isBlockedRemoteImageHost, remoteImageFailureMessage, remoteImageUrlRejection, sniffRemoteImageMime } from './remoteImageFetch'

const bytes = (...values: (number | string)[]) => Uint8Array.from(values.flatMap((value) => typeof value === 'string' ? Array.from(value, (char) => char.charCodeAt(0)) : [value]))

describe('remote image URL policy (shared/contracts/remote-image/url-policy.json)', () => {
  it('matches every shared case', () => {
    expect(contract.cases.length).toBeGreaterThan(20)
    for (const testCase of contract.cases) {
      expect({ url: testCase.url, rejection: remoteImageUrlRejection(testCase.url) }).toEqual({ url: testCase.url, rejection: testCase.rejection })
    }
  })

  it('blocks resolved addresses on this device or its network', () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '192.168.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '169.254.169.254']) {
      expect(isBlockedRemoteImageHost(address)).toBe(true)
    }
    for (const address of ['8.8.8.8', '2606:4700:4700::1111', '151.101.1.69']) {
      expect(isBlockedRemoteImageHost(address)).toBe(false)
    }
  })
})

describe('sniffRemoteImageMime', () => {
  it('recognizes raster images by their bytes', () => {
    expect(sniffRemoteImageMime(bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe('image/png')
    expect(sniffRemoteImageMime(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg')
    expect(sniffRemoteImageMime(bytes('GIF89a', 1))).toBe('image/gif')
    expect(sniffRemoteImageMime(bytes('RIFF', 0, 0, 0, 0, 'WEBPVP8 '))).toBe('image/webp')
    expect(sniffRemoteImageMime(bytes(0, 0, 0, 0x1c, 'ftypavif'))).toBe('image/avif')
    expect(sniffRemoteImageMime(bytes(0, 0, 0, 0x18, 'ftypheic'))).toBe('image/heic')
  })

  it('refuses SVG, HTML and anything else, whatever the server said', () => {
    expect(sniffRemoteImageMime(bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull()
    expect(sniffRemoteImageMime(bytes('<!doctype html><img src=x onerror=alert(1)>'))).toBeNull()
    expect(sniffRemoteImageMime(bytes(0, 0, 0, 0x18, 'ftypisom'))).toBeNull()
    expect(sniffRemoteImageMime(new Uint8Array())).toBeNull()
  })
})

describe('remoteImageFailureMessage', () => {
  it('says what went wrong, with the HTTP status when there is one', () => {
    expect(remoteImageFailureMessage('http-error', 404)).toBe('The server did not return the image. (HTTP 404)')
    expect(remoteImageFailureMessage('private-host')).toContain('local network')
  })
})
