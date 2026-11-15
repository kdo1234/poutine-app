/**
 * The Mac's page image normalizer (docs/camera-capture-ocr-design.md, D4), behind
 * `capture:normalizePage`: any image a window takes in (a drop, an import, a share) becomes the
 * JPEG page every image source stores. Electron's `nativeImage` decodes it; a JPEG's EXIF
 * orientation is applied to the pixels here, because `nativeImage` ignores it; HEIC, which neither
 * `nativeImage` nor Chromium decodes, is drawn by the system's thumbnailer at its shown size. The
 * longest edge is at most 4096 px and `toJPEG` writes no EXIF (no GPS). A PNG or JPEG is decoded only
 * when its header names a size of at most `maxDecodedPagePixels`: the bytes come from untrusted
 * intake, and a small file that declares 60000 x 60000 would decode to ~14 GB and crash main.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { CapturedPage } from '../src/domain/ocrTypes'
import { heifDisplaySize, isHeifImage, jpegExifOrientation, orientBitmap, type PixelSize, storedImageSize } from '../src/domain/pageImageGeometry'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { fitLongestEdge, pageJpegQuality } from '../src/services/captureFrame'
import { removePathIfPresent, writeFileAtomic } from './atomicWrite'

/** The part of Electron's `NativeImage` the normalizer uses. */
export type PageImage = {
  isEmpty(): boolean
  getSize(): PixelSize
  resize(options: { width: number; height: number; quality: 'best' }): PageImage
  /** Raw 4-byte pixels, in the order `fromBitmap` reads back. */
  toBitmap(): Uint8Array
  toJPEG(quality: number): Uint8Array
}

export type PageImageDecoder = {
  fromBuffer(bytes: Uint8Array): PageImage
  fromBitmap(bitmap: Uint8Array, size: PixelSize): PageImage
  /** The image drawn at `size` with its orientation applied, for formats `fromBuffer` cannot read (HEIC). */
  drawAt(bytes: Uint8Array, size: PixelSize): Promise<PageImage>
}

const unreadable = 'That image could not be read.'

/**
 * The most pixels a PNG or JPEG page may declare before it is decoded: 100 megapixels (~400 MB of
 * RGBA), well above a phone camera's 48 MP and far above the 4096 px page it is shrunk to.
 */
const maxDecodedPagePixels = 100_000_000

function page(image: PageImage): CapturedPage {
  const { width, height } = image.getSize()
  return { bytes: Uint8Array.from(image.toJPEG(Math.round(pageJpegQuality * 100))), width, height, mimeType: 'image/jpeg' }
}

/** `bytes` as a D4 page. `mimeType` is what the intake said the file is; the bytes decide. */
export async function normalizePageImageWith(decoder: PageImageDecoder, bytes: Uint8Array): Promise<CapturedPage> {
  if (isHeifImage(bytes)) {
    const shown = heifDisplaySize(bytes)
    if (!shown) throw new Error(unreadable)
    const drawn = await decoder.drawAt(bytes, fitLongestEdge(shown.width, shown.height))
    if (drawn.isEmpty()) throw new Error(unreadable)
    // The thumbnailer's image keeps the file's metadata in its JPEG; its bare pixels do not (D4: no EXIF).
    return page(decoder.fromBitmap(drawn.toBitmap(), drawn.getSize()))
  }
  // Only a PNG or JPEG whose header names its size is decoded (what nativeImage reads); never an unbounded one.
  const declared = storedImageSize(bytes)
  if (!declared) throw new Error(unreadable)
  if (declared.width * declared.height > maxDecodedPagePixels) throw new Error('That image is too large to read.')
  const image = decoder.fromBuffer(bytes)
  if (image.isEmpty()) throw new Error(unreadable)
  const stored = image.getSize()
  const fitted = fitLongestEdge(stored.width, stored.height)
  const resized = fitted.width === stored.width && fitted.height === stored.height ? image : image.resize({ ...fitted, quality: 'best' })
  const orientation = jpegExifOrientation(bytes)
  if (orientation === 1) return page(resized)
  // The bitmap's own size, not the asked one: a resize may round differently.
  const oriented = orientBitmap(resized.toBitmap(), resized.getSize(), orientation)
  return page(decoder.fromBitmap(oriented.bitmap, oriented.size))
}

/** The part of Electron's `nativeImage` module the decoder uses (passed in, so tests need no Electron). */
export type NativeImageModule = {
  createFromBuffer(buffer: Buffer): PageImage
  createFromBitmap(buffer: Buffer, options: PixelSize): PageImage
  createThumbnailFromPath(path: string, size: PixelSize): Promise<PageImage>
}

/** The decoder on Electron: HEIC goes through a temp file (deleted after) to the system thumbnailer, which applies its rotation. */
export function electronImageDecoder(nativeImage: NativeImageModule, tempDir: string): PageImageDecoder {
  return {
    fromBuffer: (bytes) => nativeImage.createFromBuffer(Buffer.from(bytes)),
    fromBitmap: (bitmap, size) => nativeImage.createFromBitmap(Buffer.from(bitmap), size),
    async drawAt(bytes, size) {
      const path = join(tempDir, `poutine-page-${randomUUID()}.heic`)
      try {
        await writeFileAtomic(path, Buffer.from(bytes), { createParents: false })
        return await nativeImage.createThumbnailFromPath(path, size)
      } finally {
        await removePathIfPresent(path)
      }
    },
  }
}

export function registerPageImageIpc(ipc: Pick<IpcRegistrar<unknown>, 'handle'>, decoder: PageImageDecoder): void {
  ipc.handle('capture:normalizePage', (_event, bytes) => normalizePageImageWith(decoder, bytes))
}
