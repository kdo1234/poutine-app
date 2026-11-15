import { describe, expect, it } from 'vitest'
import { audioFileExtensionForMime, extensionForMimeType, imageExtensionFor, mimeTypeForFileName, sniffMediaType } from './mediaTypes'

const bytes = (...values: number[]) => new Uint8Array(values)
const text = (value: string) => new TextEncoder().encode(value)
const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0)
const zip = bytes(0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0)
const compound = bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)
const pdf = text('%PDF-1.7\n')

describe('mimeTypeForFileName', () => {
  it.each([
    ['report.pdf', 'application/pdf'],
    ['Photo.JPG', 'image/jpeg'],
    ['notes.txt', 'text/plain'],
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['mystery.xyz', 'application/octet-stream'],
    ['no-extension', 'application/octet-stream'],
  ])('%s is %s', (name, mime) => {
    expect(mimeTypeForFileName(name)).toBe(mime)
  })
})

describe('extensionForMimeType and imageExtensionFor (C7: one table, sniff first)', () => {
  it.each([
    ['image/jpeg', 'jpg'],
    ['IMAGE/PNG', 'png'],
    ['image/tiff', 'tiff'],
    ['image/svg+xml', 'svg'],
    ['image/heic', 'heic'],
    ['text/markdown', 'md'],
    ['application/x-unknown', null],
  ])('%s maps back to %s', (mime, extension) => {
    expect(extensionForMimeType(mime)).toBe(extension)
  })

  it.each([
    ['audio/mp4', '.m4a'],
    ['audio/mpeg', '.mp3'],
    ['audio/wav', '.wav'],
    ['audio/ogg; codecs=opus', '.ogg'],
    ['audio/webm;codecs=opus', '.webm'],
    ['image/png', '.webm'],
    ['', '.webm'],
  ])('a recording of %s is stored as %s', (mime, extension) => {
    expect(audioFileExtensionForMime(mime)).toBe(extension)
  })

  it('the bytes win over the declared type, the table names what the bytes cannot, and a non-image is no image', () => {
    expect(imageExtensionFor(png, 'image/jpeg')).toBe('png')
    expect(imageExtensionFor(text('abc'), 'image/heic')).toBe('heic')
    expect(imageExtensionFor(text('<svg/>'), 'image/svg+xml')).toBe('svg')
    expect(imageExtensionFor(text('abc'), 'image/bmp')).toBe('bmp')
    expect(imageExtensionFor(text('abc'), 'image/x-unknown')).toBeNull()
    expect(imageExtensionFor(text('abc'), 'application/pdf')).toBeNull()
  })
})

describe('sniffMediaType (F2: extension and magic bytes, the bytes win)', () => {
  it.each([
    ['notes.md', text('# Heading\n'), 'text/markdown', 'text'],
    ['plain', text('just text'), 'text/plain', 'text'],
    ['scan.pdf', pdf, 'application/pdf', 'document'],
    ['download', pdf, 'application/pdf', 'document'],
    ['deck.pptx', zip, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'document'],
    ['mail.msg', compound, 'application/vnd.ms-outlook', 'document'],
    ['photo.png', png, 'image/png', 'image'],
    ['photo.pdf', png, 'image/png', 'image'],
    ['scan.tiff', bytes(0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0), 'image/tiff', 'image'],
    ['song.mp3', bytes(0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfe, 0x00), 'audio/mpeg', 'document'],
  ])('%s is %s', (name, head, mime, kind) => {
    const sniff = sniffMediaType(name, head)
    expect(sniff.ok ? [sniff.mediaType.mime, sniff.mediaType.kind] : sniff).toEqual([mime, kind])
  })

  it.each(['Budget.doc', 'Sheet.XLS', 'Slides.ppt'])('refuses the Office 97–2003 file %s with the format to save as', (name) => {
    expect(sniffMediaType(name, compound)).toMatchObject({ ok: false, reason: 'old-office', replacement: `${name.split('.')[1]?.toLowerCase()}x` })
  })

  it.each([
    ['report.docx', text('not a zip')],
    ['scan.pdf', text('plain text')],
    ['photo.jpg', text('plain text')],
    ['notes.md', bytes(0x00, 0x01, 0x02, 0xff)],
    ['notes.txt', zip],
  ])('calls %s a mismatch when the bytes say otherwise', (name, head) => {
    expect(sniffMediaType(name, head)).toMatchObject({ ok: false, reason: 'mismatch' })
  })

  it('names what the bytes are when it knows, so chat can type the file by them', () => {
    expect(sniffMediaType('scan.pdf', text('plain text'))).toMatchObject({ reason: 'mismatch', bytesType: { mime: 'text/plain' } })
    expect(sniffMediaType('notes.txt', zip)).toMatchObject({ reason: 'mismatch', bytesType: { extension: 'zip' } })
    expect(sniffMediaType('notes.md', bytes(0x00, 0x01, 0x02, 0xff))).not.toHaveProperty('bytesType')
  })
})
