/**
 * The web view's page image normalizer (docs/camera-capture-ocr-design.md, D4), the iOS
 * `normalizePageImage`: the image is decoded with its EXIF orientation applied to the pixels
 * (`imageOrientation: 'from-image'`; WebKit decodes HEIC), drawn on a canvas with the longest edge
 * at most 4096 px and encoded as JPEG 0.85. A canvas writes no EXIF, so no GPS survives.
 */
import type { CapturedPage } from '../domain/ocrTypes'
import { fitLongestEdge, pageJpegQuality } from './captureFrame'

const pageMimeType = 'image/jpeg' as const

type DecodedImage = { width: number; height: number; close(): void }

/** The browser calls the normalizer makes; a test passes a fake that answers like them. */
export type WebImageEngine = {
  decode(blob: Blob): Promise<DecodedImage>
  /** Draws `image` at `width` x `height` and encodes it as JPEG at `quality`; null when the canvas cannot. */
  encodeJpeg(image: DecodedImage, width: number, height: number, quality: number): Promise<Blob | null>
}

const browserImageEngine: WebImageEngine = {
  decode: (blob) => createImageBitmap(blob, { imageOrientation: 'from-image' }),
  async encodeJpeg(image, width, height, quality) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return null
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, width, height)
    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, pageMimeType, quality))
  },
}

export async function normalizePageImageInWebView(bytes: Uint8Array, mimeType: string, engine: WebImageEngine = browserImageEngine): Promise<CapturedPage> {
  let image: DecodedImage
  try {
    image = await engine.decode(new Blob([bytes as BlobPart], { type: mimeType }))
  } catch {
    throw new Error('That image could not be read.')
  }
  try {
    const { width, height } = fitLongestEdge(image.width, image.height)
    const blob = await engine.encodeJpeg(image, width, height, pageJpegQuality)
    if (!blob) throw new Error('That image could not be saved as a page.')
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height, mimeType: pageMimeType }
  } finally {
    image.close()
  }
}
