/**
 * Image format from the encoded bytes (magic numbers), never from a label.
 *
 * Labels lie: WebKit on iOS answers canvas.toBlob(…, 'image/webp' | 'image/heic')
 * with PNG bytes (sometimes labelled as the requested type), and data URLs carry
 * whatever MIME their producer claimed. Anything that names or types a stored
 * image file should derive the extension/MIME from these bytes.
 */
export type ImageFormat = { mime: string; extension: string }

/** Enough leading bytes for every signature below. */
export const imageFormatSniffLength = 16

const png: ImageFormat = { mime: 'image/png', extension: 'png' }
const jpeg: ImageFormat = { mime: 'image/jpeg', extension: 'jpg' }
const gif: ImageFormat = { mime: 'image/gif', extension: 'gif' }
const webp: ImageFormat = { mime: 'image/webp', extension: 'webp' }
const heic: ImageFormat = { mime: 'image/heic', extension: 'heic' }
const avif: ImageFormat = { mime: 'image/avif', extension: 'avif' }
const tiff: ImageFormat = { mime: 'image/tiff', extension: 'tiff' }

const heicBrands = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'])
const avifBrands = new Set(['avif', 'avis'])

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0) {
  return bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte)
}

function ascii(bytes: Uint8Array, start: number, end: number) {
  return bytes.length >= end ? String.fromCharCode(...bytes.slice(start, end)) : ''
}

/** The format the leading bytes declare, or null when they match no known image signature. */
export function imageFormatFromBytes(bytes: Uint8Array): ImageFormat | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return png
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return jpeg
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return gif
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return webp
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return tiff
  // ISO-BMFF: `<size:4>ftyp<major brand:4>`.
  if (ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12)
    if (heicBrands.has(brand)) return heic
    if (avifBrands.has(brand)) return avif
  }
  return null
}

/** {@link imageFormatFromBytes} for a Blob, ignoring `blob.type`. */
export async function imageFormatFromBlob(blob: Blob): Promise<ImageFormat | null> {
  return imageFormatFromBytes(new Uint8Array(await blob.slice(0, imageFormatSniffLength).arrayBuffer()))
}
