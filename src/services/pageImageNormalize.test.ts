import { describe, expect, it } from 'vitest'
import { normalizePageImageInWebView, type WebImageEngine } from './pageImageNormalize'

/** Answers like createImageBitmap + canvas: the decoded (already upright) size, a JPEG blob naming what was drawn. */
function fakeEngine(decoded: { width: number; height: number } | Error) {
  const calls: { type?: string; drawn?: [number, number, number]; closed: boolean } = { closed: false }
  const engine: WebImageEngine = {
    async decode(blob) {
      calls.type = blob.type
      if (decoded instanceof Error) throw decoded
      return { ...decoded, close: () => { calls.closed = true } }
    },
    async encodeJpeg(_image, width, height, quality) {
      calls.drawn = [width, height, quality]
      return new Blob([`jpeg ${width}x${height}`], { type: 'image/jpeg' })
    },
  }
  return { engine, calls }
}

describe('normalizePageImageInWebView', () => {
  it('draws the upright image within 4096 px as JPEG 0.85 and frees the bitmap', async () => {
    const { engine, calls } = fakeEngine({ width: 3024, height: 6048 })
    const page = await normalizePageImageInWebView(new Uint8Array([1]), 'image/heic', engine)
    expect(page).toMatchObject({ width: 2048, height: 4096, mimeType: 'image/jpeg' })
    expect(new TextDecoder().decode(page.bytes)).toBe('jpeg 2048x4096')
    expect(calls).toEqual({ type: 'image/heic', drawn: [2048, 4096, 0.85], closed: true })
  })

  it('says the image could not be read when the web view cannot decode it', async () => {
    const { engine } = fakeEngine(new Error('InvalidStateError'))
    await expect(normalizePageImageInWebView(new Uint8Array([1]), 'image/png', engine)).rejects.toThrow('That image could not be read.')
  })
})
