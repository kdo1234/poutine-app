import { inflateRawSync } from 'node:zlib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import MsgReaderImport from '@kenjiuno/msgreader'
import { replaceAngleSpans, replaceBetween } from './textSpans.ts'
import PostalMime from 'postal-mime'
import type { Address, Email } from 'postal-mime'
import type { SourceTextExtraction } from './sourceTextPlacement'
import { compareCodePoints } from './compareCodePoints'
import { errorMessage } from './errors'
import { maxSourceBytes } from './limits'
import type { SourceRecord } from './types'

const pdfExtractor = 'pdfjs-dist@6.4.299'
const officeExtractor = 'poutine-ooxml'
const emlExtractor = 'postal-mime@4.2.0'
const msgExtractor = '@kenjiuno/msgreader@1.29.0'
const csvExtractor = 'poutine-csv'
const textExtractor = 'utf-8'

/** The asset file that holds extracted text when the source object cannot. */

const zipEntryCap = 10_000
const damagedPdf = 'This PDF looks damaged and couldn\'t be read.'
const damagedOffice = 'This Office file looks damaged and couldn\'t be read.'
const damagedEmail = 'This email couldn\'t be read.'
const passwordProtected = 'This file is password-protected.'
const officeTooLarge = 'This Office file is larger than Poutine can extract.'
const noTextLayer = 'No text layer (scanned PDF).'
const otherNotExtracted = 'No text is extracted from this kind of file.'
const webFromClip = 'Web text comes from the page clip.'
const textNotUtf8 = 'This text file isn\'t UTF-8.'

type MsgFields = {
  subject?: string
  body?: string
  bodyHtml?: string
  html?: string
  senderName?: string
  senderEmail?: string
  recipients?: { name?: string; email?: string; recipType?: string }[]
  attachments?: { fileName?: string }[]
  error?: string
}

type MsgReaderCtor = new (data: ArrayBuffer) => { getFileData: () => MsgFields }

function msgReader(bytes: Uint8Array): { getFileData: () => MsgFields } {
  const imported = MsgReaderImport as unknown
  const nested = MsgReaderImport as { default?: MsgReaderCtor }
  const Ctor = typeof imported === 'function' ? imported as MsgReaderCtor : nested.default
  if (!Ctor) throw new Error('The email parser did not load.')
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return new Ctor(copy)
}

function extensionOf(name: string): string {
  const base = name.split(/[/\\]/u).pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase()
}

function result(partial: Omit<SourceTextExtraction, 'extractedAt'>, now: string): SourceTextExtraction {
  return { ...partial, extractedAt: now }
}

/**
 * Text from a captured source. Images are not read. iOS does not call this. A Mac calls it
 * after the save (102e) and passes `now` from the repo clock. This writes nothing.
 */
export async function extractSourceText(input: {
  mediaType: SourceRecord['mediaType']
  fileName: string
  bytes: Uint8Array
  now: string
}): Promise<SourceTextExtraction> {
  const now = input.now
  const extension = extensionOf(input.fileName)
  try {
    if (input.mediaType === 'web') return result({ text: '', status: 'unavailable', reason: webFromClip, extractor: '' }, now)
    if (input.mediaType === 'pdf') return await extractPdf(input.bytes, now)
    if (input.mediaType === 'email') return extension === 'msg' ? extractMsg(input.bytes, now) : await extractEml(input.bytes, now)
    if (input.mediaType === 'office') return extension === 'csv' ? extractCsv(input.bytes, now) : extractOffice(input.bytes, now)
    if (input.mediaType === 'text') return extractPlainText(input.bytes, now)
    return result({ text: '', status: 'unavailable', reason: otherNotExtracted, extractor: '' }, now)
  } catch (error) {
    const extractor = input.mediaType === 'pdf' ? pdfExtractor
      : input.mediaType === 'office' ? (extension === 'csv' ? csvExtractor : officeExtractor)
        : input.mediaType === 'email' ? (extension === 'msg' ? msgExtractor : emlExtractor)
          : textExtractor
    return result({ text: '', status: 'failed', reason: failureReason(input.mediaType, error), extractor }, now)
  }
}

function failureReason(mediaType: SourceRecord['mediaType'], error: unknown): string {
  if (isPasswordError(error)) return passwordProtected
  if (error instanceof Error && error.name === 'OfficeTextTooLargeError') return officeTooLarge
  if (mediaType === 'pdf') return damagedPdf
  if (mediaType === 'office') return damagedOffice
  if (mediaType === 'email') return damagedEmail
  if (mediaType === 'text') return error instanceof Error && error.message === textNotUtf8 ? textNotUtf8 : damagedEmail
  return errorMessage(error) || 'Text could not be extracted.'
}

function isPasswordError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'PasswordException' || error.name === 'OfficePasswordError')
}

async function extractPdf(bytes: Uint8Array, now: string): Promise<SourceTextExtraction> {
  const task = getDocument({ data: bytes, verbosity: 0 })
  try {
    const doc = await task.promise
    const pages: string[] = []
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number)
      const content = await page.getTextContent()
      pages.push(pdfPageText(content.items))
    }
    const text = pages.join('\n').trim()
    if (!text) return result({ text: '', status: 'unavailable', reason: noTextLayer, extractor: pdfExtractor }, now)
    return result({ text, status: 'extracted', reason: '', extractor: pdfExtractor }, now)
  } finally {
    await task.destroy()
  }
}

function pdfPageText(items: readonly unknown[]): string {
  let text = ''
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('str' in item) || typeof item.str !== 'string') continue
    text += item.str
    if ('hasEOL' in item && item.hasEOL) text += '\n'
  }
  return text
}

function extractOffice(bytes: Uint8Array, now: string): SourceTextExtraction {
  const zip = readOfficeZip(bytes)
  if (zip.error) {
    const error = new Error(zip.error === 'too-large' ? officeTooLarge : zip.error === 'password' ? passwordProtected : damagedOffice)
    error.name = zip.error === 'too-large' ? 'OfficeTextTooLargeError' : zip.error === 'password' ? 'OfficePasswordError' : 'OfficeDamagedError'
    throw error
  }
  const text = officeText(zip.files)
  if (text === null) {
    const error = new Error(damagedOffice)
    error.name = 'OfficeDamagedError'
    throw error
  }
  return result({ text: text.trim(), status: 'extracted', reason: '', extractor: officeExtractor }, now)
}

function extractCsv(bytes: Uint8Array, now: string): SourceTextExtraction {
  const decoded = decodePlainText(bytes)
  if (!decoded.ok) return result({ text: '', status: 'failed', reason: decoded.reason, extractor: csvExtractor }, now)
  return result({ text: csvToTsv(decoded.text), status: 'extracted', reason: '', extractor: csvExtractor }, now)
}

function extractPlainText(bytes: Uint8Array, now: string): SourceTextExtraction {
  const decoded = decodePlainText(bytes)
  if (!decoded.ok) return result({ text: '', status: 'failed', reason: decoded.reason, extractor: textExtractor }, now)
  return result({ text: decoded.text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n'), status: 'extracted', reason: '', extractor: textExtractor }, now)
}

async function extractEml(bytes: Uint8Array, now: string): Promise<SourceTextExtraction> {
  const email = await PostalMime.parse(bytes)
  return result({ text: emailText(email), status: 'extracted', reason: '', extractor: emlExtractor }, now)
}

function extractMsg(bytes: Uint8Array, now: string): SourceTextExtraction {
  const data = msgReader(bytes).getFileData()
  if (data.error) return result({ text: '', status: 'failed', reason: damagedEmail, extractor: msgExtractor }, now)
  return result({ text: msgText(data), status: 'extracted', reason: '', extractor: msgExtractor }, now)
}

function joinedMessage(lines: string[], body: string, attachmentNames: string[]): string {
  const attachments = attachmentNames.length > 0 ? `Attachments: ${attachmentNames.join(', ')}` : ''
  return [lines.join('\n'), body, attachments].filter(Boolean).join('\n\n')
}

function emailText(email: Email): string {
  const lines = [
    addressLine('From', email.from),
    addressLine('To', email.to),
    addressLine('Cc', email.cc),
    email.date ? `Date: ${email.date}` : '',
    email.subject ? `Subject: ${email.subject}` : '',
  ].filter(Boolean)
  const body = (email.text ?? '').replace(/\r\n/gu, '\n').trim() || htmlToText(email.html ?? '')
  const names = email.attachments.map((attachment) => attachment.filename?.trim() || '').filter(Boolean)
  return joinedMessage(lines, body, names)
}

function msgText(data: MsgFields): string {
  const recipients = data.recipients ?? []
  const to = recipients.filter((recipient) => recipient.recipType !== 'cc' && recipient.recipType !== 'bcc')
  const cc = recipients.filter((recipient) => recipient.recipType === 'cc')
  const from = personLine(data.senderName, data.senderEmail)
  const lines = [
    from ? `From: ${from}` : '',
    to.length > 0 ? `To: ${to.map((recipient) => personLine(recipient.name, recipient.email)).filter(Boolean).join(', ')}` : '',
    cc.length > 0 ? `Cc: ${cc.map((recipient) => personLine(recipient.name, recipient.email)).filter(Boolean).join(', ')}` : '',
    data.subject ? `Subject: ${data.subject}` : '',
  ].filter(Boolean)
  const body = (data.body ?? '').trim() || htmlToText(data.html ?? data.bodyHtml ?? '')
  const names = (data.attachments ?? []).map((attachment) => attachment.fileName?.trim() || '').filter(Boolean)
  return joinedMessage(lines, body, names)
}

function addressLine(label: string, value: Address | Address[] | undefined): string {
  const list = Array.isArray(value) ? value : value ? [value] : []
  const text = list.map(addressText).filter(Boolean).join(', ')
  return text ? `${label}: ${text}` : ''
}

function addressText(address: Address): string {
  if (address.group) return address.group.map((mailbox) => personLine(mailbox.name, mailbox.address)).filter(Boolean).join(', ')
  return personLine(address.name, address.address)
}

function personLine(name: string | undefined, email: string | undefined): string {
  const shown = name?.trim() ?? ''
  const mail = email?.trim() ?? ''
  if (shown && mail) return `${shown} <${mail}>`
  return shown || mail
}

/** Tags become text. The result is not rendered. */
function htmlToText(html: string): string {
  const withoutBlocks = replaceBetween(replaceBetween(html, /<script/giu, /<\/script>/giu, ''), /<style/giu, /<\/style>/giu, '')
  return replaceAngleSpans(withoutBlocks.replace(/<br\s*\/?>/giu, '\n').replace(/<\/p>/giu, '\n'), '')
    .replace(/&nbsp;/giu, ' ')
    .replace(/&amp;/giu, '&')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&#(\d+);/gu, (_match, digits: string) => safeCodePoint(Number(digits)))
    .replace(/&#x([0-9a-f]+);/giu, (_match, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/\r\n/gu, '\n')
    .trim()
}

function safeCodePoint(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return ''
  return String.fromCodePoint(value)
}

function decodePlainText(bytes: Uint8Array): { ok: true; text: string } | { ok: false; reason: string } {
  try {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(3)) }
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      return { ok: true, text: new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2)) }
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return { ok: true, text: new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2)) }
    }
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    return { ok: false, reason: textNotUtf8 }
  }
}

/** Rows of a CSV as tab-separated lines. Quotes and doubled quotes follow the usual rules. */
function csvToTsv(text: string): string {
  const source = text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? ''
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { cell += '"'; index += 1 } else quoted = false
      } else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') { row.push(cell); cell = '' }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += char
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row) }
  return rows.map((cells) => cells.join('\t')).join('\n')
}

type OfficeZip = { error?: undefined; files: Map<string, Uint8Array> } | { error: 'too-large' | 'password' | 'damaged'; files?: undefined }

type EntrySizes = { compressed: number; uncompressed: number }

/** Sizes by local header offset from the central directory; null when it is missing or damaged, 'too-large' when it declares more entries than the cap. */
function centralSizes(bytes: Uint8Array, view: DataView): Map<number, EntrySizes> | 'too-large' | null {
  let end = -1
  for (let at = bytes.length - 22; at >= 0 && at >= bytes.length - 22 - 0xffff; at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) { end = at; break }
  }
  if (end < 0) return null
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  if (count > zipEntryCap) return 'too-large'
  const sizes = new Map<number, EntrySizes>()
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return null
    sizes.set(view.getUint32(at + 42, true), { compressed: view.getUint32(at + 20, true), uncompressed: view.getUint32(at + 24, true) })
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return sizes
}

/** Stored and deflated entries. An entry whose sizes follow its data (flag bit 3) takes them from the central directory. A Zip64 size, an encrypted entry, or a declared size past the intake cap stops the read. */
function readOfficeZip(bytes: Uint8Array): OfficeZip {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return { error: 'damaged' }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const files = new Map<string, Uint8Array>()
  let offset = 0
  let total = 0
  let entries = 0
  let central: Map<number, EntrySizes> | 'too-large' | null | undefined
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const flags = view.getUint16(offset + 6, true)
    const method = view.getUint16(offset + 8, true)
    let compressed = view.getUint32(offset + 18, true)
    let uncompressed = view.getUint32(offset + 22, true)
    if ((flags & 8) !== 0) {
      central ??= centralSizes(bytes, view)
      if (central === 'too-large') return { error: 'too-large' }
      const declared = central?.get(offset)
      if (!declared) return { error: 'damaged' }
      compressed = declared.compressed
      uncompressed = declared.uncompressed
    }
    const nameLength = view.getUint16(offset + 26, true)
    const extraLength = view.getUint16(offset + 28, true)
    entries += 1
    if (entries > zipEntryCap || compressed === 0xffffffff || uncompressed === 0xffffffff) return { error: 'too-large' }
    total += uncompressed
    if (total > maxSourceBytes) return { error: 'too-large' }
    const nameStart = offset + 30
    const dataStart = nameStart + nameLength + extraLength
    const dataEnd = dataStart + compressed
    if (dataEnd < dataStart || dataEnd > bytes.length) return { error: 'damaged' }
    if ((flags & 1) !== 0) return { error: 'password' }
    const name = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(nameStart, nameStart + nameLength))
    const payload = bytes.subarray(dataStart, dataEnd)
    let data: Uint8Array | undefined
    if (method === 0) data = payload
    else if (method === 8) {
      try { data = inflateRawSync(payload) } catch { data = undefined }
    }
    if (!data) return { error: 'damaged' }
    if (data.byteLength > uncompressed || data.byteLength > maxSourceBytes) return { error: 'too-large' }
    if (data.byteLength !== uncompressed) return { error: 'damaged' }
    files.set(name, data)
    offset = dataEnd
    if ((flags & 8) !== 0) offset += offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x08074b50 ? 16 : 12
  }
  return { files }
}

/** Text of a docx, xlsx, or pptx, or null when the zip is none of those. One cell, run, or note per line. */
function officeText(files: ReadonlyMap<string, Uint8Array>): string | null {
  const document = files.get('word/document.xml')
  if (document) return paragraphText(xmlText(document), '</w:p>', 'w:t')
  const sheets = named(files, /^xl\/worksheets\/sheet\d+\.xml$/u)
  if (files.has('xl/sharedStrings.xml') || sheets.length > 0) return sheetText(files, sheets)
  const slides = named(files, /^ppt\/slides\/slide\d+\.xml$/u)
  const notes = named(files, /^ppt\/notesSlides\/notesSlide\d+\.xml$/u)
  if (slides.length === 0 && notes.length === 0) return null
  const lines = [...slides, ...notes].flatMap((name) => xmlTagTexts(xmlText(files.get(name) ?? new Uint8Array()), 'a:t'))
  return lines.join('\n')
}

function named(files: ReadonlyMap<string, Uint8Array>, pattern: RegExp): string[] {
  return [...files.keys()].filter((name) => pattern.test(name)).sort(compareCodePoints)
}

function sheetText(files: ReadonlyMap<string, Uint8Array>, sheets: readonly string[]): string {
  const shared = files.has('xl/sharedStrings.xml')
    ? xmlText(files.get('xl/sharedStrings.xml') ?? new Uint8Array()).split(/<\/si>/u).map((part) => xmlTagTexts(part, 't').join(''))
    : []
  const lines: string[] = []
  for (const name of sheets) {
    const xml = xmlText(files.get(name) ?? new Uint8Array())
    for (const match of xml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gu)) {
      const value = /<v>([\s\S]*?)<\/v>/u.exec(match[2] ?? '')?.[1]
      if (value === undefined) continue
      const kind = /\bt="([^"]*)"/u.exec(match[1] ?? '')?.[1]
      lines.push(kind === 's' ? (shared[Number(value)] ?? '') : decodeXml(value))
    }
  }
  return lines.join('\n')
}

function paragraphText(xml: string, end: string, run: string): string {
  return xml.split(end).map((part) => xmlTagTexts(part, run).join('')).filter((line) => line !== '').join('\n')
}

function xmlText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

function xmlTagTexts(xml: string, tag: string): string[] {
  const open = `<${tag}`
  const close = `</${tag}>`
  const out: string[] = []
  let from = 0
  while (from < xml.length) {
    const start = xml.indexOf(open, from)
    if (start < 0) break
    const marker = xml[start + open.length]
    if (marker !== '>' && marker !== ' ' && marker !== '\t' && marker !== '\n' && marker !== '\r') {
      from = start + open.length
      continue
    }
    const contentStart = xml.indexOf('>', start)
    if (contentStart < 0) break
    const end = xml.indexOf(close, contentStart + 1)
    if (end < 0) break
    out.push(decodeXml(xml.slice(contentStart + 1, end)))
    from = end + close.length
  }
  return out
}

function decodeXml(text: string): string {
  return text.replace(/&amp;/gu, '&').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&apos;/gu, "'")
}
