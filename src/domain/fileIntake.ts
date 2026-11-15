import { formatSourceByteSize } from './sourceFiles'
import { createShortId } from './ids'
import { maxSourceBytes } from './limits'
import { mediaTypeForFileName, mediaTypeSniffLength, sniffMediaType, type MediaType } from './mediaTypes'
import { nowDate, pad2 } from './dateKeys'

/**
 * The one owner of taking a file someone hands the app (R18): chat, note images and files,
 * Attachments > New, Quick Entry paste, and the Mac share and Dock intake all come through here.
 * Every purpose but `chat` keeps the file as a source: the size and old-Office sentences say it was
 * not saved as a source. Chat keeps its attached sentences (SRC-U2: the `attachment` purpose is gone).
 * In order: the size is checked from the file's metadata before any byte is read (F3), the type is sniffed from the extension AND the leading bytes (F2), and
 * the file gets a generated id and, when it came off the clipboard as `image.png`, a timestamped
 * name (F1). A refusal is a reason a person can read, never only a console line.
 */

export type IntakePurpose = 'chat' | 'note' | 'quickEntry' | 'sandbox' | 'source'

type IntakeRejectionReason = 'too-large' | 'old-office' | 'unsupported' | 'unreadable'

export type IntakeRejection = { ok: false; reason: IntakeRejectionReason; message: string }

export type IntakeInspection =
  | { ok: true; id: string; name: string; byteSize: number; mediaType: MediaType }
  | IntakeRejection

/** What intake needs of a file: a browser `File` has all of it. */
export type IntakeFile = Pick<File, 'name' | 'size' | 'slice'>

/** Image types every chat model that takes images accepts. */
const chatImageMimes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** The name a clipboard gives a pasted image (Chromium names every one `image.png`). */
const clipboardImageName = /^image\.[a-z0-9]+$/iu

function quoted(name: string) {
  return `“${name || 'The file'}”`
}

/** The refusal for a file of `byteSize` bytes, or null when it fits. Reads nothing.
 *  `keptAs: 'source'` (the default): the sentence does not say the file was attached. */
export function intakeSizeRejection(name: string, byteSize: number, keptAs: 'attachment' | 'source' = 'source'): IntakeRejection | null {
  if (byteSize <= maxSourceBytes) return null
  const verb = keptAs === 'source' ? "can't be saved as a source." : "can't be attached."
  return {
    ok: false,
    reason: 'too-large',
    message: `${quoted(name)} is ${formatSourceByteSize(byteSize)}; files over ${formatSourceByteSize(maxSourceBytes)} ${verb}`,
  }
}

/**
 * The name a file is kept under: its own, except a clipboard image (`image.png`, or no name),
 * which is named like a macOS screenshot from `now` ("Screenshot 2026-10-22 at 20.41.07.png")
 * so two pastes never share the generic name.
 */
export function intakeFileName(name: string, mediaType: MediaType, now = nowDate()): string {
  const trimmed = name.trim()
  if (trimmed && !(mediaType.kind === 'image' && clipboardImageName.test(trimmed))) return trimmed
  const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} at ${pad2(now.getHours())}.${pad2(now.getMinutes())}.${pad2(now.getSeconds())}`
  const extension = mediaType.extension || 'bin'
  return `${mediaType.kind === 'image' ? 'Screenshot' : 'Pasted file'} ${stamp}.${extension}`
}

function purposeRejection(name: string, mediaType: MediaType, purpose: IntakePurpose): IntakeRejection | null {
  if (purpose !== 'chat') return null
  if (mediaType.kind === 'text' || chatImageMimes.has(mediaType.mime)) return null
  const label = mediaType.extension ? mediaType.extension.toUpperCase() : 'this kind of'
  return {
    ok: false,
    reason: 'unsupported',
    message: `${quoted(name)} wasn't attached: chat can't read ${label} files yet. Attach a PNG, JPEG, GIF or WebP image, or a text file.`,
  }
}

/** What intake knows of a file before reading it: its name, its size from metadata, and a way to read its first bytes. */
type IntakeSource = { name: string; byteSize: number; head: () => Promise<Uint8Array> }

function unreadable(name: string): IntakeRejection {
  return { ok: false, reason: 'unreadable', message: `${quoted(name)} couldn't be read.` }
}

/**
 * The sniffed type `purpose` keeps the file under. No purpose refuses a file whose bytes contradict
 * its name: a note, a source or a share types it by its name; chat types it by
 * what the bytes are recognised as when the sniffer knows (the provider decodes by the declared type,
 * so a JPEG named .png goes out as image/jpeg), else by its name. An old Office format is refused
 * everywhere (D3).
 */
function intakeMediaType(name: string, head: Uint8Array, purpose: IntakePurpose): MediaType | IntakeRejection {
  const sniff = sniffMediaType(name, head)
  if (sniff.ok) return sniff.mediaType
  if (sniff.reason === 'old-office') {
    const again = purpose !== 'chat' ? 'add it again.' : 'attach it again.'
    return { ok: false, reason: 'old-office', message: `${quoted(name)} is an old Office format. Save it as .${sniff.replacement} and ${again}` }
  }
  return purpose === 'chat' && sniff.bytesType ? sniff.bytesType : mediaTypeForFileName(name)
}

async function inspectIntake(source: IntakeSource, purpose: IntakePurpose, now?: Date): Promise<IntakeInspection> {
  const tooLarge = intakeSizeRejection(source.name, source.byteSize, purpose === 'chat' ? 'attachment' : 'source')
  if (tooLarge) return tooLarge
  let head: Uint8Array
  try {
    head = await source.head()
  } catch {
    return unreadable(source.name)
  }
  const mediaType = intakeMediaType(source.name, head, purpose)
  if ('ok' in mediaType) return mediaType
  const refused = purposeRejection(source.name, mediaType, purpose)
  if (refused) return refused
  return { ok: true, id: createShortId('source'), name: intakeFileName(source.name, mediaType, now), byteSize: source.byteSize, mediaType }
}

/**
 * Checks a file for `purpose` without reading more than its first few hundred bytes: the size
 * first, from `file.size`, then the sniffed type, then what `purpose` takes.
 */
export function inspectIntakeFile(file: IntakeFile, purpose: IntakePurpose, now?: Date): Promise<IntakeInspection> {
  return inspectIntake({ name: file.name, byteSize: file.size, head: async () => new Uint8Array(await file.slice(0, mediaTypeSniffLength).arrayBuffer()) }, purpose, now)
}

/**
 * Checks bytes a host read only after its own size check from `stat` (Electron's staged share
 * and Dock files, a picked file): the same steps as {@link inspectIntakeFile}.
 */
export function inspectIntakeBytes(name: string, bytes: Uint8Array, purpose: IntakePurpose, now?: Date): Promise<IntakeInspection> {
  return inspectIntake({ name, byteSize: bytes.byteLength, head: () => Promise.resolve(bytes.subarray(0, mediaTypeSniffLength)) }, purpose, now)
}

/**
 * Checks a file whose bytes stay where they are (iOS's staged picker copy, which never crosses the
 * bridge) from its size and name alone: the size cap, an old Office name, a type from the name.
 */
export function inspectIntakeByName(name: string, byteSize: number, purpose: IntakePurpose, now?: Date): Promise<IntakeInspection> {
  return inspectIntake({ name, byteSize, head: () => Promise.resolve(new Uint8Array()) }, purpose, now)
}

export type IntakeBytes = Extract<IntakeInspection, { ok: true }> & { bytes: Uint8Array }

/** A file checked by {@link inspectIntakeFile} and only then read whole: a refused file is never read. */
export async function readIntakeBytes(file: IntakeFile & Pick<Blob, 'arrayBuffer'>, purpose: IntakePurpose, now?: Date): Promise<IntakeBytes | IntakeRejection> {
  const inspection = await inspectIntakeFile(file, purpose, now)
  if (!inspection.ok) return inspection
  try {
    return { ...inspection, bytes: new Uint8Array(await file.arrayBuffer()) }
  } catch {
    return unreadable(file.name)
  }
}

function readWith(read: (reader: FileReader) => void): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('The file could not be read.')))
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
    read(reader)
  })
}

/** Files a picker or a drop handed over, in list order. Callers inspect each one (SJ7). */
export function intakeFileList(list: ArrayLike<File> | null | undefined): File[] {
  return list ? Array.from(list) : []
}

/** An inspected file's bytes as a data URL labelled with its sniffed type, never the file's own label. */
export function readIntakeDataUrl(file: Blob, mime: string): Promise<string> {
  const labelled = new Blob([file], { type: mime })
  return readWith((reader) => reader.readAsDataURL(labelled))
}
