/**
 * Turns the capture window's live video into what the rest of the capture flow uses: a JPEG page
 * (docs/camera-capture-ocr-design.md, D4: quality 0.85, longest edge at most 4096, drawn through a
 * canvas so no EXIF survives) and a small grayscale frame for src/domain/captureStability.ts.
 */
import type { CapturedPage } from '../domain/ocrTypes'

const jpegMimeType = 'image/jpeg' as const
const pageMaxEdge = 4096
export const pageJpegQuality = 0.85
const stabilityFrameSize = { width: 64, height: 48 } as const

/** The size that fits `width` x `height` in `maxEdge` on the longest side, never upscaling. */
export function fitLongestEdge(width: number, height: number, maxEdge: number = pageMaxEdge): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (longest <= maxEdge) return { width, height }
  const scale = maxEdge / longest
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** What the capture window needs from the browser's video and canvas; a test passes a fake. */
export type CaptureEngine = {
  /** The current video frame as a JPEG page, or null while the video has no picture. */
  encode(video: HTMLVideoElement): Promise<CapturedPage | null>
  /** A downsampled grayscale frame (stabilityFrameSize), or null while the video has no picture. */
  sample(video: HTMLVideoElement): Uint8Array | null
  /** The pixel size of JPEG bytes (a corrected document image). */
  imageSize(bytes: Uint8Array): Promise<{ width: number; height: number }>
}

function drawFrame(video: HTMLVideoElement, width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } | null {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.drawImage(video, 0, 0, width, height)
  return { canvas, context }
}

export const browserCaptureEngine: CaptureEngine = {
  async encode(video) {
    if (video.videoWidth === 0 || video.videoHeight === 0) return null
    const { width, height } = fitLongestEdge(video.videoWidth, video.videoHeight)
    const drawn = drawFrame(video, width, height)
    if (!drawn) return null
    const blob = await new Promise<Blob | null>((resolve) => drawn.canvas.toBlob(resolve, jpegMimeType, pageJpegQuality))
    if (!blob) return null
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height, mimeType: jpegMimeType }
  },
  sample(video) {
    if (video.videoWidth === 0 || video.videoHeight === 0) return null
    const drawn = drawFrame(video, stabilityFrameSize.width, stabilityFrameSize.height)
    if (!drawn) return null
    const { data } = drawn.context.getImageData(0, 0, stabilityFrameSize.width, stabilityFrameSize.height)
    const gray = new Uint8Array(stabilityFrameSize.width * stabilityFrameSize.height)
    for (let i = 0; i < gray.length; i += 1) gray[i] = Math.round(0.299 * (data[i * 4] ?? 0) + 0.587 * (data[i * 4 + 1] ?? 0) + 0.114 * (data[i * 4 + 2] ?? 0))
    return gray
  },
  async imageSize(bytes) {
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: jpegMimeType }))
    try {
      return { width: bitmap.width, height: bitmap.height }
    } finally {
      bitmap.close()
    }
  },
}
