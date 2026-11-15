/**
 * Blob construction for inline file previews.
 *
 * A source file's `mimeType` and `fileName` come from synced object files,
 * so they are untrusted. A preview blob is loaded as an app-origin `blob:`
 * URL; if its type were taken from `mimeType`, a "PDF" with `text/html`
 * would render as an app-origin HTML document inside the renderer. The type
 * is therefore fixed per preview kind and the bytes must look like that kind:
 * PDFs must carry the `%PDF-` header and are always typed application/pdf;
 * images are typed only from a raster/SVG allowlist (an <img> never runs
 * script, whatever the bytes).
 */

import { isMissingFileError, plainErrorCause } from './errorText/errorCore'

export type FilePreviewKind = 'pdf' | 'image'

/** The file a source asks the one preview to show. The path stays out of the panel. */
export type FilePreviewTarget = {
  relativePath: string
  mimeType: string
  fileName: string
  title: string
  kind: FilePreviewKind | null
}

/**
 * What a file's inline preview shows (SE5), typed: never a "Loading preview…" that
 * does not end. `unreadable` covers a read that failed and bytes that are not the kind
 * (`invalid`); `unsupported` is a file type with no inline preview, or a platform that can't
 * read the file's bytes.
 */
export type FilePreviewState =
  | { state: 'loading' }
  | { state: 'ready'; url: string }
  | { state: 'missing' }
  | { state: 'unreadable'; cause: string } | { state: 'unreadable'; invalid: FilePreviewKind }
  | { state: 'unsupported'; reason: 'type' | 'platform' }

/** The state of a preview whose file read rejected with `error`: a file that is not there is `missing`. */
export function fileReadFailure(error: unknown): FilePreviewState {
  return isMissingFileError(error) ? { state: 'missing' } : { state: 'unreadable', cause: plainErrorCause(error) }
}

/** The line a preview that shows no file says (every state but `ready`). */
export function filePreviewMessage(preview: Exclude<FilePreviewState, { state: 'ready' }>): string {
  if (preview.state === 'loading') return 'Loading preview…'
  if (preview.state === 'missing') return "No inline preview: the attached file isn't in the vault."
  if (preview.state === 'unsupported') return preview.reason === 'type' ? 'No inline preview for this file type.' : "This device can't show an inline preview of this file."
  if ('invalid' in preview) return `No inline preview: the file is not a valid ${preview.invalid === 'pdf' ? 'PDF' : 'image'}.`
  return `No inline preview: Poutine couldn't read the file. ${preview.cause}`
}

const pdfMagic = [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-
/** PDF readers accept the header anywhere in the first 1024 bytes. */
const pdfHeaderWindow = 1024

const previewImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/heic', 'image/heif', 'image/svg+xml'])

export function hasPdfHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length - pdfMagic.length, pdfHeaderWindow - pdfMagic.length)
  for (let offset = 0; offset <= limit; offset += 1) {
    if (pdfMagic.every((byte, index) => bytes[offset + index] === byte)) return true
  }
  return false
}

/** The Blob to preview, or null when the bytes don't match the kind (no preview). */
export function filePreviewBlob(bytes: Uint8Array, kind: FilePreviewKind, declaredMimeType: string): Blob | null {
  if (kind === 'pdf') {
    return hasPdfHeader(bytes) ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }) : null
  }
  const type = declaredMimeType.trim().toLowerCase()
  return new Blob([bytes as Uint8Array<ArrayBuffer>], previewImageTypes.has(type) ? { type } : undefined)
}
