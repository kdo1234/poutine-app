/**
 * What the page image normalizers (D4, docs/camera-capture-ocr-design.md) read from an image file
 * before they draw it: the EXIF orientation of a JPEG, the shown size of a HEIF/HEIC image (whose
 * pixels Chromium cannot decode), the stored size a PNG or JPEG header declares, and the pixel moves that apply an orientation to a bitmap. Pure.
 */

/** EXIF orientation 1..8 (1: as stored). */
export type ImageOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8

export type PixelSize = { width: number; height: number }

const exifHeader = [0x45, 0x78, 0x69, 0x66, 0, 0] // "Exif\0\0"
const orientationTag = 0x0112

function u16(bytes: Uint8Array, offset: number, little: boolean): number {
  const a = bytes[offset] ?? 0
  const b = bytes[offset + 1] ?? 0
  return little ? a | (b << 8) : (a << 8) | b
}

function u32(bytes: Uint8Array, offset: number, little = false): number {
  const a = bytes[offset] ?? 0
  const b = bytes[offset + 1] ?? 0
  const c = bytes[offset + 2] ?? 0
  const d = bytes[offset + 3] ?? 0
  return (little ? (d << 24) | (c << 16) | (b << 8) | a : (a << 24) | (b << 16) | (c << 8) | d) >>> 0
}

function orientationInTiff(bytes: Uint8Array, tiff: number, end: number): ImageOrientation {
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49
  if (!little && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return 1
  const ifd = tiff + u32(bytes, tiff + 4, little)
  if (ifd + 2 > end) return 1
  const count = u16(bytes, ifd, little)
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12
    if (entry + 12 > end) return 1
    if (u16(bytes, entry, little) !== orientationTag) continue
    const value = u16(bytes, entry + 8, little)
    return value >= 1 && value <= 8 ? (value as ImageOrientation) : 1
  }
  return 1
}

/** The EXIF orientation of JPEG bytes; 1 for anything else or a JPEG without one. */
export function jpegExifOrientation(bytes: Uint8Array): ImageOrientation {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1
  let offset = 2
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1] ?? 0
    // Start of scan: the metadata segments are behind.
    if (marker === 0xda) return 1
    const length = u16(bytes, offset + 2, false)
    const body = offset + 4
    if (marker === 0xe1 && exifHeader.every((byte, index) => bytes[body + index] === byte)) {
      return orientationInTiff(bytes, body + exifHeader.length, Math.min(bytes.length, offset + 2 + length))
    }
    offset += 2 + length
  }
  return 1
}

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
// "IHDR": the chunk every PNG starts with, holding its width and height.
const pngHeaderChunk = [0x49, 0x48, 0x44, 0x52]

/** Whether `marker` is a JPEG start-of-frame (C0..CF except DHT C4, JPG C8 and DAC CC): its body holds the size. */
function isJpegFrameMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

/**
 * The stored pixel size a PNG (IHDR) or JPEG (start-of-frame) header declares, read before any
 * pixels are decoded; null for any other bytes or a header that names no size.
 */
export function storedImageSize(bytes: Uint8Array): PixelSize | null {
  if (pngSignature.every((byte, index) => bytes[index] === byte) && pngHeaderChunk.every((byte, index) => bytes[12 + index] === byte)) {
    const width = u32(bytes, 16)
    const height = u32(bytes, 20)
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1] ?? 0
    // A fill byte before a marker.
    if (marker === 0xff) {
      offset += 1
      continue
    }
    if (marker === 0xda || marker === 0xd9) return null
    if (isJpegFrameMarker(marker)) {
      const height = u16(bytes, offset + 5, false)
      const width = u16(bytes, offset + 7, false)
      return offset + 9 <= bytes.length && width > 0 && height > 0 ? { width, height } : null
    }
    offset += 2 + u16(bytes, offset + 2, false)
  }
  return null
}

/** Whether `orientation` turns the picture a quarter, so its shown width is its stored height. */
function orientationSwapsAxes(orientation: ImageOrientation): boolean {
  return orientation >= 5
}

const heifBrands = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'])
const heifContainers = new Set(['meta', 'iprp', 'ipco'])

/** Whether the bytes are a HEIF/HEIC image (an ISO BMFF `ftyp` box naming a HEIF brand). */
export function isHeifImage(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp') return false
  const size = Math.min(u32(bytes, 0), bytes.length)
  for (let offset = 8; offset + 4 <= size; offset += 4) {
    // Offset 12 is the minor version, not a brand.
    if (offset === 12) continue
    if (heifBrands.has(String.fromCharCode(...bytes.subarray(offset, offset + 4)))) return true
  }
  return false
}

/**
 * The shown size of a HEIF image: the largest `ispe` (the primary image; tiles and thumbnails are
 * smaller), its axes swapped when an `irot` turns it a quarter. Null when the file names no size.
 */
export function heifDisplaySize(bytes: Uint8Array): PixelSize | null {
  let best: PixelSize | null = null
  let quarterTurn = false
  const walk = (start: number, end: number) => {
    let offset = start
    while (offset + 8 <= end) {
      let size = u32(bytes, offset)
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
      let header = 8
      if (size === 1) {
        // A 64-bit size; a page image is far below 4 GB, so the high word is zero.
        size = u32(bytes, offset + 12)
        header = 16
      } else if (size === 0) {
        size = end - offset
      }
      if (size < header || offset + size > end) return
      const body = offset + header
      if (type === 'ispe') {
        const width = u32(bytes, body + 4)
        const height = u32(bytes, body + 8)
        if (width > 0 && height > 0 && (!best || width * height > best.width * best.height)) best = { width, height }
      } else if (type === 'irot') {
        if (((bytes[body] ?? 0) & 1) === 1) quarterTurn = true
      } else if (heifContainers.has(type)) {
        // `meta` is a full box: version and flags come before its children.
        walk(type === 'meta' ? body + 4 : body, offset + size)
      }
      offset += size
    }
  }
  walk(0, bytes.length)
  const found = best as PixelSize | null
  if (!found) return null
  return quarterTurn ? { width: found.height, height: found.width } : found
}

/**
 * A 4-byte-per-pixel bitmap (BGRA or RGBA, the order is kept) drawn as `orientation` says, so the
 * result needs no orientation tag. Returns the new bitmap and its size.
 */
export function orientBitmap(bitmap: Uint8Array, size: PixelSize, orientation: ImageOrientation): { bitmap: Uint8Array; size: PixelSize } {
  if (orientation === 1) return { bitmap, size }
  const { width, height } = size
  const out = orientationSwapsAxes(orientation) ? { width: height, height: width } : { width, height }
  const result = new Uint8Array(out.width * out.height * 4)
  for (let y = 0; y < out.height; y += 1) {
    for (let x = 0; x < out.width; x += 1) {
      const [sx, sy] = sourcePixel(orientation, x, y, width, height)
      const from = (sy * width + sx) * 4
      const to = (y * out.width + x) * 4
      result[to] = bitmap[from] ?? 0
      result[to + 1] = bitmap[from + 1] ?? 0
      result[to + 2] = bitmap[from + 2] ?? 0
      result[to + 3] = bitmap[from + 3] ?? 0
    }
  }
  return { bitmap: result, size: out }
}

/** The stored pixel shown at (x, y) of the oriented picture. */
function sourcePixel(orientation: ImageOrientation, x: number, y: number, width: number, height: number): [number, number] {
  switch (orientation) {
    case 2: return [width - 1 - x, y]
    case 3: return [width - 1 - x, height - 1 - y]
    case 4: return [x, height - 1 - y]
    case 5: return [y, x]
    case 6: return [y, height - 1 - x]
    case 7: return [width - 1 - y, height - 1 - x]
    case 8: return [width - 1 - y, x]
    default: return [x, y]
  }
}
