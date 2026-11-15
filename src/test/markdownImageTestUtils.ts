import { vi } from 'vitest'

export function installMarkdownImageAssetMocks(options: {
  naturalWidth: number
  naturalHeight: number
  randomUUID?: `${string}-${string}-${string}-${string}-${string}`
  writeBinaryFile?: ReturnType<typeof vi.fn>
  blob?: Blob
  /** MIME types the fake canvas can encode; others fall back to PNG like a real browser. Omit to always return `blob`. */
  encodes?: string[]
  /** MIME types the fake canvas labels as requested but writes as PNG bytes (WebKit on iOS does this for image/heic and image/webp). */
  mislabels?: string[]
}) {
  const writeBinaryFile = options.writeBinaryFile ?? vi.fn(async () => ({ ok: true }))
  Object.defineProperty(window, 'poutine', {
    configurable: true,
    value: { writeBinaryFile },
  })
  if (options.randomUUID) {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(options.randomUUID)
  }
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:image')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: vi.fn(async () => undefined) })
  Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { configurable: true, get: () => options.naturalWidth })
  Object.defineProperty(HTMLImageElement.prototype, 'naturalHeight', { configurable: true, get: () => options.naturalHeight })

  const createElement = document.createElement.bind(document)
  const canvasSizes: Array<{ width: number; height: number; type?: string }> = []
  const blob = options.blob ?? new Blob([encodedImageHeader('image/webp')], { type: 'image/webp' })
  // Electron's createElement overload includes webview. This spy only builds canvases.
  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    if (tagName !== 'canvas') return createElement(tagName)
    const canvas = createElement('canvas')
    return Object.assign(canvas, {
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toBlob: vi.fn((callback: (value: Blob) => void, type?: string) => {
        if (!options.encodes) {
          canvasSizes.push({ width: canvas.width, height: canvas.height })
          callback(blob)
          return
        }
        const encoded = type && options.encodes.includes(type) ? type : 'image/png'
        canvasSizes.push({ width: canvas.width, height: canvas.height, type: encoded })
        const label = type && options.mislabels?.includes(type) ? type : encoded
        callback(new Blob([encodedImageHeader(encoded)], { type: label }))
      }),
    }) as HTMLCanvasElement
  }) as typeof document.createElement)

  return { canvasSizes, writeBinaryFile }
}

/** The first bytes a real encoder writes for `type` (enough for a format sniff). */
function encodedImageHeader(type: string): Uint8Array<ArrayBuffer> {
  const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
  if (type === 'image/heic') return new Uint8Array([0, 0, 0, 0x18, ...ascii('ftypheic'), 0, 0, 0, 0])
  if (type === 'image/jpeg') return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, ...ascii('JFIF')])
  if (type === 'image/webp') return new Uint8Array([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')])
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
}
