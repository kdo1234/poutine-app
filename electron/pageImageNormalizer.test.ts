import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { electronImageDecoder, normalizePageImageWith, type PageImage, type PageImageDecoder } from './pageImageNormalizer'
import type { PixelSize } from '../src/domain/pageImageGeometry'

/** An image like nativeImage's: a BGRA bitmap; resize samples the nearest pixel; toJPEG names the size and quality (no EXIF). */
function bitmapImage(bitmap: Uint8Array, size: PixelSize): PageImage {
  return {
    isEmpty: () => size.width === 0,
    getSize: () => size,
    resize({ width, height }) {
      const out = new Uint8Array(width * height * 4)
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const from = (Math.floor((y * size.height) / height) * size.width + Math.floor((x * size.width) / width)) * 4
          out.set(bitmap.subarray(from, from + 4), (y * width + x) * 4)
        }
      }
      return bitmapImage(out, { width, height })
    },
    toBitmap: () => bitmap,
    toJPEG: (quality) => new TextEncoder().encode(`jpeg ${size.width}x${size.height} q${quality} first=${bitmap[0]}`),
  }
}

/** A decoder like nativeImage's: knows the images it was given, empty for anything else (HEIC). */
function fakeDecoder(images: Map<Uint8Array, PageImage>) {
  const drawn: PixelSize[] = []
  const decoder: PageImageDecoder = {
    fromBuffer: (bytes) => images.get(bytes) ?? bitmapImage(new Uint8Array(), { width: 0, height: 0 }),
    fromBitmap: (bitmap, size) => bitmapImage(bitmap, size),
    async drawAt(_bytes, size) {
      drawn.push(size)
      return bitmapImage(new Uint8Array(size.width * size.height * 4), size)
    },
  }
  return { decoder, drawn }
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** A filled BGRA bitmap whose first pixel is 7 and the rest 1. */
function filled(size: PixelSize) {
  const bitmap = new Uint8Array(size.width * size.height * 4).fill(1)
  bitmap[0] = 7
  return bitmap
}

const be32 = (value: number) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
/** A PNG signature and IHDR chunk declaring `width` x `height`. */
const pngHeader = (width: number, height: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(width), ...be32(height), 8, 6, 0, 0, 0])
const png = pngHeader(40, 30)
// A JPEG header whose EXIF says "rotate 90 clockwise" (orientation 6).
const rotatedJpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
  0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  // Start of frame: 8-bit, 2 x 3, three components.
  0xff, 0xc0, 0x00, 0x11, 8, 0x00, 0x02, 0x00, 0x03, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  0xff, 0xda, 0x00, 0x02,
])

describe('normalizePageImageWith', () => {
  it('keeps an image within 4096 px at its size and encodes JPEG 85', async () => {
    const { decoder } = fakeDecoder(new Map([[png, bitmapImage(filled({ width: 40, height: 30 }), { width: 40, height: 30 })]]))
    const page = await normalizePageImageWith(decoder, png)
    expect(page).toMatchObject({ width: 40, height: 30, mimeType: 'image/jpeg' })
    expect(text(page.bytes)).toBe('jpeg 40x30 q85 first=7')
  })

  it('shrinks the longest edge to 4096 px', async () => {
    const wide = pngHeader(8192, 2)
    const { decoder } = fakeDecoder(new Map([[wide, bitmapImage(filled({ width: 8192, height: 2 }), { width: 8192, height: 2 })]]))
    expect(await normalizePageImageWith(decoder, wide)).toMatchObject({ width: 4096, height: 1 })
  })

  it('applies a JPEG EXIF orientation to the pixels, so the page is upright with no tag', async () => {
    // 3 x 2 with the top-left pixel marked: after a quarter turn clockwise it is the top-right one.
    const { decoder } = fakeDecoder(new Map([[rotatedJpeg, bitmapImage(filled({ width: 3, height: 2 }), { width: 3, height: 2 })]]))
    const page = await normalizePageImageWith(decoder, rotatedJpeg)
    expect(page).toMatchObject({ width: 2, height: 3 })
    expect(text(page.bytes)).toBe('jpeg 2x3 q85 first=1')
  })

  it('draws a HEIC image at its shown size, within 4096 px, through the thumbnailer', async () => {
    const box = (type: string, body: number[]) => [...be32(body.length + 8), ...[...type].map((char) => char.charCodeAt(0)), ...body]
    const ispe = box('ispe', [0, 0, 0, 0, ...be32(8000), ...be32(6000)])
    const bytes = new Uint8Array([...box('ftyp', [0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0]), ...box('meta', [0, 0, 0, 0, ...box('iprp', box('ipco', [...ispe, ...box('irot', [3])]))])])
    const { decoder, drawn } = fakeDecoder(new Map())
    expect(await normalizePageImageWith(decoder, bytes)).toMatchObject({ width: 3072, height: 4096 })
    expect(drawn).toEqual([{ width: 3072, height: 4096 }])
  })

  it('refuses a PNG that declares more pixels than the cap without decoding it', async () => {
    // A small file whose IHDR says 60000 x 60000: ~14 GB of pixels if decoded.
    const bomb = pngHeader(60000, 60000)
    const decoded: Uint8Array[] = []
    const { decoder } = fakeDecoder(new Map())
    const watching: PageImageDecoder = { ...decoder, fromBuffer: (bytes) => (decoded.push(bytes), decoder.fromBuffer(bytes)) }
    await expect(normalizePageImageWith(watching, bomb)).rejects.toThrow(/too large/u)
    expect(decoded).toEqual([])
  })

  it('refuses a JPEG whose frame header declares more pixels than the cap without decoding it', async () => {
    const bomb = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 8, 0xea, 0x60, 0xea, 0x60, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0x00, 0x02])
    const decoded: Uint8Array[] = []
    const { decoder } = fakeDecoder(new Map())
    const watching: PageImageDecoder = { ...decoder, fromBuffer: (bytes) => (decoded.push(bytes), decoder.fromBuffer(bytes)) }
    await expect(normalizePageImageWith(watching, bomb)).rejects.toThrow(/too large/u)
    expect(decoded).toEqual([])
  })

  it('refuses bytes no decoder reads', async () => {
    const { decoder } = fakeDecoder(new Map())
    await expect(normalizePageImageWith(decoder, new Uint8Array([1, 2, 3]))).rejects.toThrow('That image could not be read.')
  })
})

describe('electronImageDecoder', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('hands HEIC to the thumbnailer as a temp file and deletes the file after', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'poutine-page-test-'))
    dirs.push(temp)
    const seen: Array<{ bytes: string; size: PixelSize; path: string }> = []
    const decoder = electronImageDecoder({
      createFromBuffer: () => bitmapImage(new Uint8Array(), { width: 0, height: 0 }),
      createFromBitmap: (bitmap, size) => bitmapImage(bitmap, size),
      async createThumbnailFromPath(path, size) {
        seen.push({ bytes: readFileSync(path).toString('hex'), size, path })
        return bitmapImage(new Uint8Array(size.width * size.height * 4), size)
      },
    }, temp)
    const image = await decoder.drawAt(new Uint8Array([0xab, 0xcd]), { width: 4, height: 3 })
    expect(image.getSize()).toEqual({ width: 4, height: 3 })
    expect(seen).toMatchObject([{ bytes: 'abcd', size: { width: 4, height: 3 } }])
    expect(seen[0]?.path.startsWith(temp)).toBe(true)
    expect(existsSync(seen[0]?.path ?? temp)).toBe(false)
  })
})
