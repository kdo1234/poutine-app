import { describe, expect, it } from 'vitest'
import { imageFormatFromBlob, imageFormatFromBytes } from './imageFormat'

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
const isoBmff = (brand: string) => new Uint8Array([0, 0, 0, 0x18, ...ascii(`ftyp${brand}`), 0, 0, 0, 0])

describe('imageFormatFromBytes', () => {
  it('names the format its magic number declares', () => {
    expect(imageFormatFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toEqual({ mime: 'image/png', extension: 'png' })
    expect(imageFormatFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))).toEqual({ mime: 'image/jpeg', extension: 'jpg' })
    expect(imageFormatFromBytes(new Uint8Array([...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WEBP')]))).toEqual({ mime: 'image/webp', extension: 'webp' })
    expect(imageFormatFromBytes(new Uint8Array(ascii('GIF89a')))).toEqual({ mime: 'image/gif', extension: 'gif' })
    expect(imageFormatFromBytes(new Uint8Array(ascii('GIF87a')))).toEqual({ mime: 'image/gif', extension: 'gif' })
  })

  it('reads the ISO-BMFF ftyp brand for HEIC and AVIF', () => {
    for (const brand of ['heic', 'heix', 'mif1', 'msf1']) expect(imageFormatFromBytes(isoBmff(brand))).toEqual({ mime: 'image/heic', extension: 'heic' })
    expect(imageFormatFromBytes(isoBmff('avif'))).toEqual({ mime: 'image/avif', extension: 'avif' })
    expect(imageFormatFromBytes(isoBmff('mp42'))).toBeNull()
  })

  it('returns null for unknown or truncated bytes instead of guessing', () => {
    expect(imageFormatFromBytes(new Uint8Array(ascii('webp')))).toBeNull()
    expect(imageFormatFromBytes(new Uint8Array([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVE')]))).toBeNull()
    expect(imageFormatFromBytes(new Uint8Array([0x89, 0x50]))).toBeNull()
    expect(imageFormatFromBytes(new Uint8Array())).toBeNull()
  })
})

describe('imageFormatFromBlob', () => {
  it('trusts the bytes over the Blob label (WebKit labels its PNG fallback as the requested type)', async () => {
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/webp' })
    expect(await imageFormatFromBlob(png)).toEqual({ mime: 'image/png', extension: 'png' })
  })
})
