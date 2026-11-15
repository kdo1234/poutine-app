import { imageFormatFromBytes, imageFormatSniffLength } from './imageFormat'

/**
 * The ext↔MIME table and the media-type decision for a file someone hands the app (C7, the
 * minimal slice item 18 needs; item 67 folds the remaining tables in). A file's type comes from
 * its extension AND its leading bytes: a label (a browser's `File.type`, a dropped `.md` with an
 * empty type) is never trusted on its own, and when the bytes say otherwise the bytes win.
 */
const mimeTypesByExtension: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  // `tiff` first: the extension a TIFF's bytes name (imageFormat.ts) is the one its type maps back to.
  tiff: 'image/tiff',
  tif: 'image/tiff',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  webm: 'audio/webm',
  zip: 'application/zip',
  eml: 'message/rfc822',
  msg: 'application/vnd.ms-outlook',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

const genericBinary = 'application/octet-stream'

/** The type of bytes nothing names: a host's own declared type (a UTType's MIME) says more. */
export const genericBinaryMime = genericBinary

/** The Office 97–2003 formats every intake path rejects, with the format to save as instead (D3). */
const officeReplacements: Readonly<Record<string, string>> = { doc: 'docx', xls: 'xlsx', ppt: 'pptx' }

/** Formats whose bytes are text: an extension that says so is believed when the bytes are text. */
const textExtensions = new Set(['txt', 'md', 'markdown', 'csv', 'json'])

/** Formats stored in a ZIP container: their bytes only say "zip", so the extension names them. */
const zipContainerExtensions = new Set(['docx', 'xlsx', 'pptx', 'zip'])

/** Formats stored in an OLE compound file (Office 97–2003, Outlook .msg). */
const compoundFileExtensions = new Set(['doc', 'xls', 'ppt', 'msg'])

/** Enough leading bytes for every signature {@link sniffMediaType} checks. */
export const mediaTypeSniffLength = Math.max(imageFormatSniffLength, 512)

type MediaTypeKind = 'image' | 'text' | 'document'

export type MediaType = {
  /** Lower-case extension the type is known by (`png`, `md`), or '' when nothing names it. */
  extension: string
  mime: string
  kind: MediaTypeKind
}

export type MediaTypeSniff =
  | { ok: true; mediaType: MediaType }
  | { ok: false; reason: 'old-office'; extension: string; replacement: string }
  /** `bytesType`: what the bytes are recognised as, when the sniffer knows (a ZIP archive, text). */
  | { ok: false; reason: 'mismatch'; extension: string; detected: string; bytesType?: MediaType }

/** A file name's lower-case extension, or '' when it has none. */
function fileExtension(fileName: string): string {
  return /\.([a-z0-9]+)$/iu.exec(fileName)?.[1]?.toLowerCase() ?? ''
}

/** Best-effort MIME type from a file name's extension, for platforms (e.g. a native file-open
 *  dialog) that hand back only a path — a generic binary type when the extension is unknown. */
export function mimeTypeForFileName(fileName: string): string {
  return mimeTypesByExtension[fileExtension(fileName)] ?? genericBinary
}

/** The extension a MIME type is known by (the table's first one: `image/jpeg` is `jpg`), or null when the table has none. */
export function extensionForMimeType(mime: string): string | null {
  const wanted = mime.trim().toLowerCase()
  return Object.keys(mimeTypesByExtension).find((extension) => mimeTypesByExtension[extension] === wanted) ?? null
}

/** The extension (with its dot) a recorded audio MIME type is stored under, from the table: `.webm` when the type is not a known audio one. */
export function audioFileExtensionForMime(mime: string): string {
  const base = mime.split(';')[0] ?? ''
  const extension = extensionForMimeType(base)
  return extension && mimeTypesByExtension[extension]?.startsWith('audio/') ? `.${extension}` : '.webm'
}

/**
 * The extension to store an image under (a clipboard clipping, a clip's screenshot): its bytes
 * first, then its declared MIME type through the table. Null when neither names an image, so a
 * HEIC, SVG or BMP is never filed as `.jpg` (C7).
 */
export function imageExtensionFor(bytes: Uint8Array, declaredMime: string): string | null {
  const sniffed = imageFormatFromBytes(bytes)
  if (sniffed) return sniffed.extension
  const extension = extensionForMimeType(declaredMime)
  return extension && kindOf(mimeTypesByExtension[extension] ?? '') === 'image' ? extension : null
}

function kindOf(mime: string): MediaTypeKind {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('text/') || mime === 'application/json') return 'text'
  return 'document'
}

function mediaTypeFor(extension: string, mime = mimeTypesByExtension[extension] ?? genericBinary): MediaType {
  return { extension, mime, kind: kindOf(mime) }
}

/** A file's type from its name alone, for a file whose bytes can't confirm it. */
export function mediaTypeForFileName(fileName: string): MediaType {
  return mediaTypeFor(fileExtension(fileName))
}

function startsWithAscii(bytes: Uint8Array, text: string) {
  return bytes.length >= text.length && [...text].every((char, index) => bytes[index] === char.charCodeAt(0))
}

/** Whether the leading bytes read as UTF-8 text (no NUL, every sequence well formed except one cut at the end). */
function looksLikeText(bytes: Uint8Array) {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true })
    return true
  } catch {
    // best-effort: bytes that are not UTF-8 are not text
    return false
  }
}

/** The container the leading bytes declare, apart from images. */
function containerFromBytes(bytes: Uint8Array): 'pdf' | 'zip' | 'compound' | null {
  if (startsWithAscii(bytes, '%PDF-')) return 'pdf'
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05) && (bytes[3] === 0x04 || bytes[3] === 0x06)) return 'zip'
  if (bytes.length >= 8 && [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, index) => bytes[index] === byte)) return 'compound'
  return null
}

/**
 * The media type of a file from its name and leading bytes (`head`, at least
 * {@link mediaTypeSniffLength} bytes when the file has them). The declared type is ignored: the
 * bytes decide, the extension names what the bytes cannot tell apart (ZIP/OLE containers, text
 * formats). An Office 97–2003 extension is refused; an extension the bytes contradict (a `.pdf`
 * that holds a PNG is a PNG, but a `.docx` that is not a ZIP) is a mismatch.
 */
export function sniffMediaType(fileName: string, head: Uint8Array): MediaTypeSniff {
  const extension = fileExtension(fileName)
  const replacement = officeReplacements[extension]
  if (replacement) return { ok: false, reason: 'old-office', extension, replacement }
  const image = imageFormatFromBytes(head)
  if (image) return { ok: true, mediaType: { extension: image.extension, mime: image.mime, kind: 'image' } }
  const container = containerFromBytes(head)
  if (container === 'pdf') return { ok: true, mediaType: mediaTypeFor('pdf') }
  if (container === 'zip') {
    return zipContainerExtensions.has(extension)
      ? { ok: true, mediaType: mediaTypeFor(extension) }
      : extension === '' ? { ok: true, mediaType: mediaTypeFor('zip') } : { ok: false, reason: 'mismatch', extension, detected: 'a ZIP archive', bytesType: mediaTypeFor('zip') }
  }
  if (container === 'compound') {
    return compoundFileExtensions.has(extension) ? { ok: true, mediaType: mediaTypeFor(extension) } : { ok: false, reason: 'mismatch', extension, detected: 'an Office 97–2003 file' }
  }
  const named = mimeTypesByExtension[extension]
  if (zipContainerExtensions.has(extension) || compoundFileExtensions.has(extension) || extension === 'pdf' || (named && kindOf(named) === 'image' && extension !== 'svg')) {
    return looksLikeText(head)
      ? { ok: false, reason: 'mismatch', extension, detected: 'text', bytesType: mediaTypeFor('txt') }
      : { ok: false, reason: 'mismatch', extension, detected: 'something else' }
  }
  if (looksLikeText(head)) {
    if (textExtensions.has(extension) || extension === 'svg') return { ok: true, mediaType: mediaTypeFor(extension) }
    return named ? { ok: false, reason: 'mismatch', extension, detected: 'text', bytesType: mediaTypeFor('txt') } : { ok: true, mediaType: mediaTypeFor(extension, 'text/plain') }
  }
  if (textExtensions.has(extension)) return { ok: false, reason: 'mismatch', extension, detected: 'binary data' }
  return { ok: true, mediaType: mediaTypeFor(extension) }
}
