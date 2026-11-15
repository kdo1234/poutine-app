import { Buffer } from 'node:buffer'
import { createRequire } from 'node:module'
import { deflateRawSync } from 'node:zlib'
import { burn } from '@kenjiuno/msgreader/lib/Burner.js'
import { TypeEnum } from '@kenjiuno/msgreader/lib/Reader.js'
import { describe, expect, it } from 'vitest'
import { maxSourceBytes } from './limits'
import { objectSchemas } from './objectSchemas'
import { extractSourceText } from './sourceTextExtraction'

const require = createRequire(import.meta.url)
const now = '2026-11-07T15:00:00.000Z'

function packageVersion(name: string): string {
  return (require(`${name}/package.json`) as { version: string }).version
}

function pdfBytes(text: string): Uint8Array {
  const stream = text ? `BT /F1 24 Tf 72 72 Td (${text}) Tj ET` : ''
  let body = '%PDF-1.4\n'
  const offsets = [0]
  const add = (obj: string) => { offsets.push(body.length); body += obj }
  add('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  add('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n')
  add('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n')
  add(`4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`)
  add('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n')
  const xref = body.length
  let table = 'xref\n0 6\n0000000000 65535 f \n'
  for (let index = 1; index <= 5; index += 1) table += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  body += `${table}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(body)
}

/** Stored zip. With `descriptor`, local sizes are zero (flag bit 3) and a data descriptor follows each entry. */
function zipStored(files: { name: string; data: Uint8Array }[], descriptor = false): Uint8Array {
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  const enc = new TextEncoder()
  for (const file of files) {
    const name = enc.encode(file.name)
    const local = new Uint8Array(30 + name.length)
    const view = new DataView(local.buffer)
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, descriptor ? 8 : 0, true)
    view.setUint32(18, descriptor ? 0 : file.data.length, true)
    view.setUint32(22, descriptor ? 0 : file.data.length, true)
    view.setUint16(26, name.length, true)
    local.set(name, 30)
    const trailer = new Uint8Array(descriptor ? 16 : 0)
    if (descriptor) {
      const tail = new DataView(trailer.buffer)
      tail.setUint32(0, 0x08074b50, true)
      tail.setUint32(8, file.data.length, true)
      tail.setUint32(12, file.data.length, true)
    }
    chunks.push(local, file.data, trailer)
    const cen = new Uint8Array(46 + name.length)
    const directory = new DataView(cen.buffer)
    directory.setUint32(0, 0x02014b50, true)
    directory.setUint16(4, 20, true)
    directory.setUint16(6, 20, true)
    directory.setUint16(8, descriptor ? 8 : 0, true)
    directory.setUint32(20, file.data.length, true)
    directory.setUint32(24, file.data.length, true)
    directory.setUint16(28, name.length, true)
    directory.setUint32(42, offset, true)
    cen.set(name, 46)
    central.push(cen)
    offset += local.length + file.data.length + trailer.length
  }
  const centralStart = offset
  let centralSize = 0
  for (const entry of central) { chunks.push(entry); centralSize += entry.length }
  const end = new Uint8Array(22)
  const tail = new DataView(end.buffer)
  tail.setUint32(0, 0x06054b50, true)
  tail.setUint16(8, files.length, true)
  tail.setUint16(10, files.length, true)
  tail.setUint32(12, centralSize, true)
  tail.setUint32(16, centralStart, true)
  chunks.push(end)
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let position = 0
  for (const chunk of chunks) { out.set(chunk, position); position += chunk.length }
  return out
}

const xml = (text: string) => new TextEncoder().encode(text)

function utf16(text: string): Uint8Array {
  return Uint8Array.from(Buffer.from(`${text}\0`, 'utf16le'))
}

function msgDocument(name: string, bytes: Uint8Array) {
  return { name, type: TypeEnum.DOCUMENT, length: bytes.length, binaryProvider: () => bytes }
}

function sampleMsg(): Uint8Array {
  const bytes = burn([
    { name: 'Root Entry', type: TypeEnum.ROOT, length: 0, children: [1, 2, 3, 4, 5, 6] },
    msgDocument('__substg1.0_0037001F', utf16('Lunch')),
    msgDocument('__substg1.0_1000001F', utf16('Soup today.')),
    msgDocument('__substg1.0_0C1A001F', utf16('Alex')),
    msgDocument('__substg1.0_0C1F001F', utf16('alex@example.com')),
    { name: '__recip_version1.0_#00000000', type: TypeEnum.DIRECTORY, length: 0, children: [7, 8] },
    { name: '__attach_version1.0_#00000000', type: TypeEnum.DIRECTORY, length: 0, children: [9] },
    msgDocument('__substg1.0_3001001F', utf16('Bo')),
    msgDocument('__substg1.0_3003001F', utf16('bo@example.com')),
    msgDocument('__substg1.0_3707001F', utf16('notes.txt')),
  ])
  return Uint8Array.from(bytes)
}

describe('extractSourceText', () => {
  it('reads a PDF text layer and leaves a scanned page unavailable', async () => {
    const read = await extractSourceText({ mediaType: 'pdf', fileName: 'Note.pdf', bytes: pdfBytes('Hello Poutine'), now })
    expect(read).toMatchObject({ text: 'Hello Poutine', status: 'extracted', reason: '', extractor: `pdfjs-dist@${packageVersion('pdfjs-dist')}`, extractedAt: now })
    const scanned = await extractSourceText({ mediaType: 'pdf', fileName: 'Scan.pdf', bytes: pdfBytes(''), now })
    expect(scanned).toMatchObject({ text: '', status: 'unavailable', reason: 'No text layer (scanned PDF).' })
  })

  it('says a damaged PDF could not be read', async () => {
    const damaged = await extractSourceText({ mediaType: 'pdf', fileName: 'Broken.pdf', bytes: new TextEncoder().encode('%PDF-1.4\nnot a pdf'), now })
    expect(damaged).toMatchObject({ text: '', status: 'failed', reason: 'This PDF looks damaged and couldn\'t be read.' })
  })

  it('says an encrypted PDF is password-protected', async () => {
    // A standard-handler (RC4, 40-bit) /Encrypt dictionary whose user password is not empty: pdf.js asks for one.
    const hex32 = (byte: string) => `<${byte.repeat(32)}>`
    const encrypted = [
      '%PDF-1.4',
      '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
      '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj',
      `4 0 obj<</Filter/Standard/V 1/R 2/P -4/O${hex32('ab')}/U${hex32('cd')}>>endobj`,
      `trailer<</Root 1 0 R/Size 5/Encrypt 4 0 R/ID[${hex32('01')}${hex32('02')}]>>`,
      '%%EOF',
    ].join('\n')
    const read = await extractSourceText({ mediaType: 'pdf', fileName: 'Locked.pdf', bytes: new TextEncoder().encode(encrypted), now })
    expect(read).toMatchObject({ text: '', status: 'failed', reason: 'This file is password-protected.' })
  })

  it('reads a docx, a workbook, and slide notes', async () => {
    const docx = zipStored([{
      name: 'word/document.xml',
      data: xml('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello Word</w:t></w:r></w:p></w:body></w:document>'),
    }])
    const xlsx = zipStored([
      { name: 'xl/sharedStrings.xml', data: xml('<?xml version="1.0"?><sst><si><t>Alpha</t></si><si><t>Beta</t></si></sst>') },
      { name: 'xl/worksheets/sheet1.xml', data: xml('<?xml version="1.0"?><worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c><v>3</v></c></row></sheetData></worksheet>') },
    ])
    const pptx = zipStored([
      { name: 'ppt/slides/slide1.xml', data: xml('<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Slide one</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>') },
      { name: 'ppt/notesSlides/notesSlide1.xml', data: xml('<?xml version="1.0"?><p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker note</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>') },
    ])
    const extractor = 'poutine-ooxml'
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Note.docx', bytes: docx, now })).toMatchObject({ text: 'Hello Word', status: 'extracted', extractor })
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Sheet.xlsx', bytes: xlsx, now })).toMatchObject({ text: 'Alpha\nBeta\n3', status: 'extracted', extractor })
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Deck.pptx', bytes: pptx, now })).toMatchObject({ text: 'Slide one\nSpeaker note', status: 'extracted', extractor })
  })

  it('reads data-descriptor entries and refuses a hostile one', async () => {
    const docx = zipStored([{ name: 'word/document.xml', data: xml('<w:document><w:body><w:p><w:r><w:t>Hello Descriptor</w:t></w:r></w:p></w:body></w:document>') }], true)
    const xlsx = zipStored([
      { name: 'xl/sharedStrings.xml', data: xml('<?xml version="1.0"?><sst><si><t>Alpha</t></si></sst>') },
      { name: 'xl/worksheets/sheet1.xml', data: xml('<?xml version="1.0"?><worksheet><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>') },
    ], true)
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Note.docx', bytes: docx, now })).toMatchObject({ text: 'Hello Descriptor', status: 'extracted' })
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Sheet.xlsx', bytes: xlsx, now })).toMatchObject({ text: 'Alpha', status: 'extracted' })
    const huge = Uint8Array.from(docx)
    const central = new DataView(huge.buffer).getUint32(huge.length - 6, true)
    new DataView(huge.buffer).setUint32(central + 24, maxSourceBytes + 1, true)
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Huge.docx', bytes: huge, now })).toMatchObject({ text: '', status: 'failed', reason: 'This Office file is larger than Poutine can extract.' })
    const noDirectory = docx.subarray(0, central)
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Cut.docx', bytes: noDirectory, now })).toMatchObject({ text: '', status: 'failed', reason: 'This Office file looks damaged and couldn\'t be read.' })
    const crowded = Uint8Array.from(docx)
    new DataView(crowded.buffer).setUint16(crowded.length - 12, 10_001, true)
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Crowded.docx', bytes: crowded, now })).toMatchObject({ status: 'failed', reason: 'This Office file is larger than Poutine can extract.' })
    const plain = zipStored([
      { name: 'word/document.xml', data: xml('<w:document><w:body><w:p><w:r><w:t>Kept</w:t></w:r></w:p></w:body></w:document>') },
      { name: 'word/other.xml', data: xml('<x/>') },
    ])
    const second = 30 + 'word/document.xml'.length + xml('<w:document><w:body><w:p><w:r><w:t>Kept</w:t></w:r></w:p></w:body></w:document>').length
    new DataView(plain.buffer).setUint16(second + 6, 8, true)
    const unlisted = plain.subarray(0, new DataView(plain.buffer).getUint32(plain.length - 6, true))
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Unlisted.docx', bytes: unlisted, now })).toMatchObject({ text: '', status: 'failed', reason: 'This Office file looks damaged and couldn\'t be read.' })
    const zip64 = Uint8Array.from(docx)
    new DataView(zip64.buffer).setUint32(central + 20, 0xffffffff, true)
    expect(await extractSourceText({ mediaType: 'office', fileName: 'Big.docx', bytes: zip64, now })).toMatchObject({ status: 'failed' })
  })

  it('turns a CSV into tab-separated text, quotes included', async () => {
    const csv = new TextEncoder().encode('a,"b,c","say ""hi"""\n1,2,3\n')
    const read = await extractSourceText({ mediaType: 'office', fileName: 'Rows.csv', bytes: csv, now })
    expect(read).toMatchObject({ text: 'a\tb,c\tsay "hi"\n1\t2\t3', status: 'extracted', extractor: 'poutine-csv' })
  })

  it('stops before an Office file whose declared size is past the intake cap', async () => {
    const name = new TextEncoder().encode('word/document.xml')
    const local = new Uint8Array(30 + name.length + 4)
    const view = new DataView(local.buffer)
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(4, 20, true)
    view.setUint32(18, 4, true)
    view.setUint32(22, maxSourceBytes + 1, true)
    view.setUint16(26, name.length, true)
    local.set(name, 30)
    const read = await extractSourceText({ mediaType: 'office', fileName: 'Huge.docx', bytes: local, now })
    expect(read).toMatchObject({ text: '', status: 'failed', reason: 'This Office file is larger than Poutine can extract.', extractor: 'poutine-ooxml' })
  })

  it('reads a deflated document and refuses an encrypted zip', async () => {
    const plain = xml('<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello Deflate</w:t></w:r></w:p></w:body></w:document>')
    const compressed = deflateRawSync(plain)
    const name = new TextEncoder().encode('word/document.xml')
    const local = new Uint8Array(30 + name.length + compressed.length)
    const view = new DataView(local.buffer)
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(8, 8, true)
    view.setUint32(18, compressed.length, true)
    view.setUint32(22, plain.length, true)
    view.setUint16(26, name.length, true)
    local.set(name, 30)
    local.set(compressed, 30 + name.length)
    const read = await extractSourceText({ mediaType: 'office', fileName: 'Note.docx', bytes: local, now })
    expect(read).toMatchObject({ text: 'Hello Deflate', status: 'extracted', extractor: 'poutine-ooxml' })
    const locked = Uint8Array.from(local)
    new DataView(locked.buffer).setUint16(6, 1, true)
    const refused = await extractSourceText({ mediaType: 'office', fileName: 'Secret.docx', bytes: locked, now })
    expect(refused).toMatchObject({ text: '', status: 'failed', reason: 'This file is password-protected.', extractor: 'poutine-ooxml' })
  })

  it('says a damaged Office file could not be read', async () => {
    const read = await extractSourceText({ mediaType: 'office', fileName: 'Broken.docx', bytes: new TextEncoder().encode('not a document'), now })
    expect(read).toMatchObject({ text: '', status: 'failed', reason: 'This Office file looks damaged and couldn\'t be read.' })
  })

  it('reads an email as text and lists attachment names', async () => {
    const eml = new TextEncoder().encode([
      'From: Alex <alex@example.com>',
      'To: Bo <bo@example.com>',
      'Subject: Lunch',
      'Date: Fri, 7 Nov 2026 12:00:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=b',
      '',
      '--b',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<style>p{color:red}</style><script>secret()</script><p>Soup &amp; bread</p>',
      '--b',
      'Content-Type: text/plain; name="notes.txt"',
      'Content-Disposition: attachment; filename="notes.txt"',
      '',
      'secret attachment body',
      '--b--',
      '',
    ].join('\r\n'))
    const read = await extractSourceText({ mediaType: 'email', fileName: 'Lunch.eml', bytes: eml, now })
    expect(read.status).toBe('extracted')
    expect(read.extractor).toBe(`postal-mime@${packageVersion('postal-mime')}`)
    expect(read.text).toContain('From: Alex <alex@example.com>')
    expect(read.text).toContain('To: Bo <bo@example.com>')
    expect(read.text).toContain('Subject: Lunch')
    expect(read.text).toContain('Soup & bread')
    expect(read.text).toContain('Attachments: notes.txt')
    expect(read.text).not.toContain('secret')
    expect(read.text).not.toContain('<p>')
  })

  it('reads an Outlook message the same way', async () => {
    const read = await extractSourceText({ mediaType: 'email', fileName: 'Lunch.msg', bytes: sampleMsg(), now })
    expect(read.status).toBe('extracted')
    expect(read.extractor).toBe(`@kenjiuno/msgreader@${packageVersion('@kenjiuno/msgreader')}`)
    expect(read.text).toContain('From: Alex <alex@example.com>')
    expect(read.text).toContain('To: Bo <bo@example.com>')
    expect(read.text).toContain('Subject: Lunch')
    expect(read.text).toContain('Soup today.')
    expect(read.text).toContain('Attachments: notes.txt')
  })

  it('says a damaged Outlook message could not be read', async () => {
    const read = await extractSourceText({ mediaType: 'email', fileName: 'Broken.msg', bytes: new Uint8Array(64), now })
    expect(read).toMatchObject({ text: '', status: 'failed', reason: 'This email couldn\'t be read.' })
  })

  it('decodes UTF-8 and UTF-16 text, and refuses other bytes', async () => {
    const utf8 = await extractSourceText({ mediaType: 'text', fileName: 'Note.txt', bytes: new TextEncoder().encode('plain line'), now })
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('bom line')])
    const utf16 = new Uint8Array([0xff, 0xfe, ...Buffer.from('wide line', 'utf16le')])
    expect(utf8).toMatchObject({ text: 'plain line', status: 'extracted', extractor: 'utf-8' })
    expect(await extractSourceText({ mediaType: 'text', fileName: 'Bom.txt', bytes: bom, now })).toMatchObject({ text: 'bom line', status: 'extracted' })
    expect(await extractSourceText({ mediaType: 'text', fileName: 'Wide.txt', bytes: utf16, now })).toMatchObject({ text: 'wide line', status: 'extracted' })
    const bad = await extractSourceText({ mediaType: 'text', fileName: 'Bad.txt', bytes: new Uint8Array([0xff, 0x00, 0x41]), now })
    expect(bad).toMatchObject({ text: '', status: 'failed', reason: 'This text file isn\'t UTF-8.' })
  })

  it('does not extract a web clip or another kind of file', async () => {
    const web = await extractSourceText({ mediaType: 'web', fileName: 'Page.html', bytes: new TextEncoder().encode('<p>Hello</p>'), now })
    expect(web).toMatchObject({ text: '', status: 'unavailable', reason: 'Web text comes from the page clip.', extractor: '' })
    const other = await extractSourceText({ mediaType: 'other', fileName: 'Bundle.zip', bytes: new Uint8Array([0x50, 0x4b, 3, 4]), now })
    expect(other).toMatchObject({ text: '', status: 'unavailable', reason: 'No text is extracted from this kind of file.', extractor: '' })
  })

  it('offers extracted, partial, unavailable, and failed, and no pending status', () => {
    const field = objectSchemas.source.fields.find((entry) => entry.key === 'extractionStatus')
    expect(field?.enumValues).toEqual(['extracted', 'partial', 'unavailable', 'failed'])
  })
})
