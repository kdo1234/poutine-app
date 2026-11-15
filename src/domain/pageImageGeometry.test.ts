import { describe, expect, it } from 'vitest'
import { heifDisplaySize, isHeifImage, jpegExifOrientation, orientBitmap, type ImageOrientation } from './pageImageGeometry'

const be16 = (value: number) => [(value >> 8) & 0xff, value & 0xff]
const le16 = (value: number) => [value & 0xff, (value >> 8) & 0xff]
const be32 = (value: number) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))

/** A JPEG header as a camera writes it: SOI, JFIF APP0, an EXIF APP1 with the orientation tag (after another tag), then SOS. */
function jpegWithOrientation(orientation: number, order: 'II' | 'MM' = 'II'): Uint8Array {
  const u16 = order === 'II' ? le16 : be16
  const u32 = order === 'II' ? (value: number) => [...be32(value)].reverse() : be32
  const entry = (tag: number, value: number) => [...u16(tag), ...u16(3), ...u32(1), ...u16(value), 0, 0]
  const tiff = [...ascii(order), ...u16(42), ...u32(8), ...u16(2), ...entry(0x010f, 0), ...entry(0x0112, orientation), ...u32(0)]
  const exif = [...ascii('Exif'), 0, 0, ...tiff]
  const jfif = [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...be16(jfif.length + 2), ...jfif, 0xff, 0xe1, ...be16(exif.length + 2), ...exif, 0xff, 0xda, 0, 2])
}

const box = (type: string, body: number[]) => [...be32(body.length + 8), ...ascii(type), ...body]
const fullBox = (type: string, body: number[]) => box(type, [0, 0, 0, 0, ...body])

/** A HEIC file's boxes: the primary (grid) size, a smaller tile size, and optionally a quarter turn. */
function heic(options: { brand?: string; rotation?: number } = {}): Uint8Array {
  const ispe = (width: number, height: number) => fullBox('ispe', [...be32(width), ...be32(height)])
  const ipco = box('ipco', [...ispe(512, 512), ...ispe(4032, 3024), ...(options.rotation === undefined ? [] : box('irot', [options.rotation]))])
  return new Uint8Array([
    ...box('ftyp', [...ascii(options.brand ?? 'heic'), 0, 0, 0, 0, ...ascii('mif1'), ...ascii('heic')]),
    ...fullBox('meta', [...fullBox('hdlr', [0, 0, 0, 0, ...ascii('pict')]), ...box('iprp', ipco)]),
    ...box('mdat', [1, 2, 3]),
  ])
}

describe('jpegExifOrientation', () => {
  it.each([1, 3, 6, 8] as const)('reads orientation %i from a little-endian EXIF segment after JFIF', (orientation) => {
    expect(jpegExifOrientation(jpegWithOrientation(orientation))).toBe(orientation)
  })

  it('reads a big-endian EXIF segment', () => {
    expect(jpegExifOrientation(jpegWithOrientation(6, 'MM'))).toBe(6)
  })

  it('is 1 for a PNG, a JPEG without EXIF, a value out of range and a truncated file', () => {
    expect(jpegExifOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1)
    expect(jpegExifOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1)
    expect(jpegExifOrientation(jpegWithOrientation(9))).toBe(1)
    expect(jpegExifOrientation(jpegWithOrientation(6).subarray(0, 30))).toBe(1)
  })
})

describe('HEIF size', () => {
  it('knows a HEIC file by its ftyp brand and nothing else', () => {
    expect(isHeifImage(heic())).toBe(true)
    expect(isHeifImage(heic({ brand: 'mif1' }))).toBe(true)
    expect(isHeifImage(new Uint8Array(box('ftyp', [...ascii('avif'), 0, 0, 0, 0, ...ascii('avif')])))).toBe(false)
    expect(isHeifImage(jpegWithOrientation(1))).toBe(false)
  })

  it('takes the largest image size and swaps it for a quarter turn', () => {
    expect(heifDisplaySize(heic())).toEqual({ width: 4032, height: 3024 })
    expect(heifDisplaySize(heic({ rotation: 1 }))).toEqual({ width: 3024, height: 4032 })
    expect(heifDisplaySize(heic({ rotation: 2 }))).toEqual({ width: 4032, height: 3024 })
  })

  it('is null when the file names no size', () => {
    expect(heifDisplaySize(new Uint8Array(box('ftyp', ascii('heic'))))).toBeNull()
  })
})

describe('orientBitmap', () => {
  // A 3 x 2 bitmap whose pixel value is its index: 0 1 2 / 3 4 5.
  const bitmap = new Uint8Array(Array.from({ length: 6 }, (_, index) => [index, 0, 0, 255]).flat())
  const pixels = (result: { bitmap: Uint8Array }) => Array.from({ length: result.bitmap.length / 4 }, (_, index) => result.bitmap[index * 4])

  it.each<[ImageOrientation, { width: number; height: number }, number[]]>([
    [1, { width: 3, height: 2 }, [0, 1, 2, 3, 4, 5]],
    [2, { width: 3, height: 2 }, [2, 1, 0, 5, 4, 3]],
    [3, { width: 3, height: 2 }, [5, 4, 3, 2, 1, 0]],
    [4, { width: 3, height: 2 }, [3, 4, 5, 0, 1, 2]],
    [5, { width: 2, height: 3 }, [0, 3, 1, 4, 2, 5]],
    [6, { width: 2, height: 3 }, [3, 0, 4, 1, 5, 2]],
    [7, { width: 2, height: 3 }, [5, 2, 4, 1, 3, 0]],
    [8, { width: 2, height: 3 }, [2, 5, 1, 4, 0, 3]],
  ])('orientation %i draws the picture upright', (orientation, size, expected) => {
    const result = orientBitmap(bitmap, { width: 3, height: 2 }, orientation)
    expect(result.size).toEqual(size)
    expect(pixels(result)).toEqual(expected)
  })
})
