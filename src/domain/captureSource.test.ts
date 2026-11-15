import { describe, expect, it } from 'vitest'
import keepVectors from '../../shared/contracts/source-media/keep-decision.json' with { type: 'json' }
import { setClockForTests } from './dateKeys'
import { maxSourceBytes } from './limits'
import { captureSource, captureUrlFromDrop, mergeCapturedFileSource } from './captureSource'
import { createBlankSourceRecord } from './sourceCreation'
import { companionNoteIdForSource } from './browserClipImport'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const pdf = new TextEncoder().encode('%PDF-1.4\n')
const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04])
const oldOffice = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const now = '2026-11-07T15:00:00.000Z'

describe('captureSource', () => {
  it('makes a pdf, image, email, office file, or plain file a source of that type', async () => {
    const cases = [
      { name: 'Paper.pdf', bytes: pdf, mediaType: 'pdf' },
      { name: 'Letter.eml', bytes: new TextEncoder().encode('From: a@b.c\n'), mediaType: 'email' },
      { name: 'Sheet.csv', bytes: new TextEncoder().encode('a,b\n'), mediaType: 'office' },
      { name: 'Notes.txt', bytes: new TextEncoder().encode('hello'), mediaType: 'text' },
      { name: 'Page.md', bytes: new TextEncoder().encode('# page'), mediaType: 'text' },
      { name: 'Deck.pptx', bytes: zip, mediaType: 'office' },
    ] as const
    for (const item of cases) {
      const captured = await captureSource({ origin: 'import', name: item.name, byteSize: item.bytes.byteLength, bytes: item.bytes, now })
      expect(captured.ok ? captured : captured.message).toMatchObject({ ok: true, shape: 'file', source: { mediaType: item.mediaType, name: item.name } })
    }
  })

  it('plans an image file (by its bytes, whatever its name says) as an image source with no asset path, for the page store', async () => {
    for (const name of ['Shot.png', 'Scan.pdf']) {
      const image = await captureSource({ origin: 'dock', name, byteSize: png.byteLength, bytes: png, links: { projectId: 'project_a' }, now })
      expect(image).toMatchObject({ ok: true, shape: 'image', bytes: png, source: { mediaType: 'image', name, originalFileName: name, projectId: 'project_a' } })
      if (image.ok && image.shape === 'image') {
        expect(image.source.id).toBe(`source_file_${image.source.contentHash.slice(0, 12)}`)
        expect(image.source.assetPath ?? '').toBe('')
        expect(image.source.extractionStatus).not.toBe('unavailable')
      }
    }
  })

  it('keeps a zip, a video, and JSON as other, with their size and no text job', async () => {
    const cases = [
      { name: 'Bundle.zip', bytes: zip },
      { name: 'Clip.mp4', bytes: new Uint8Array([0, 0, 0, 1]) },
      { name: 'Data.json', bytes: new TextEncoder().encode('{"a":1}') },
    ]
    for (const item of cases) {
      const result = await captureSource({ origin: 'dock', name: item.name, byteSize: item.bytes.byteLength, bytes: item.bytes, now })
      expect(result).toMatchObject({
        ok: true,
        shape: 'file',
        source: { mediaType: 'other', byteSize: item.bytes.byteLength, extractionStatus: 'unavailable', readableText: '' },
      })
      if (result.ok && result.shape === 'file') expect(result.assetRelativePath).toBe(`assets/${result.source.id}/${item.name}`)
    }
    const pdfResult = await captureSource({ origin: 'dock', name: 'Paper.pdf', byteSize: pdf.byteLength, bytes: pdf, now })
    expect(pdfResult.ok && pdfResult.shape === 'file' ? pdfResult.source.extractionStatus : 'x').toBeUndefined()
  })

  it('refuses an old Office file, and the sentence does not say it was attached', async () => {
    const legacy = await captureSource({ origin: 'sources-drop', name: 'Budget.doc', byteSize: oldOffice.byteLength, bytes: oldOffice, now })
    expect(legacy.ok).toBe(false)
    if (!legacy.ok) expect(legacy.message).toMatch(/old Office format/u)
    if (!legacy.ok) expect(legacy.message).not.toMatch(/attach/iu)
  })

  it('links a source and gives it a fresh id when a task, person, or chat link is set; a project alone still dedupes', async () => {
    const plain = await captureSource({ origin: 'import', name: 'Paper.pdf', byteSize: pdf.byteLength, bytes: pdf, now })
    const projectOnly = await captureSource({ origin: 'import', name: 'Paper.pdf', byteSize: pdf.byteLength, bytes: pdf, links: { projectId: 'project_a' }, now })
    const linked = { origin: 'dock', name: 'Paper.pdf', byteSize: pdf.byteLength, bytes: pdf, links: { projectId: 'project_a', taskId: ' task_a ', people: ['person_a', 'person_a', ' '], chatId: 'chat_a' }, now } as const
    const first = await captureSource(linked)
    const second = await captureSource(linked)
    if (!plain.ok || plain.shape !== 'file' || !projectOnly.ok || projectOnly.shape !== 'file') throw new Error('capture failed')
    if (!first.ok || first.shape !== 'file' || !second.ok || second.shape !== 'file') throw new Error('capture failed')
    expect(projectOnly.source.id).toBe(plain.source.id)
    expect(projectOnly.source.projectId).toBe('project_a')
    expect(first.source.id).toMatch(/^source_[a-z0-9]+$/u)
    expect(first.source.id).not.toMatch(/^source_file_/u)
    expect(first.source.id).not.toBe(second.source.id)
    expect(first.source.contentHash).toBe(plain.source.contentHash)
    expect(first.assetRelativePath).toBe(`assets/${first.source.id}/Paper.pdf`)
    expect(first.source).toMatchObject({ projectId: 'project_a', taskId: 'task_a', people: ['person_a'], chatId: 'chat_a' })
  })

  it('refuses an oversize file as a source and does not read a type', async () => {
    const result = await captureSource({ origin: 'new-source', name: 'huge.png', byteSize: maxSourceBytes + 1, now })
    expect(result).toMatchObject({ ok: false, message: '“huge.png” is 50 MB; files over 50 MB can\'t be saved as a source.' })
  })

  it('uses one id for the same bytes and keeps an optional companion note', async () => {
    const first = await captureSource({ origin: 'dock', name: 'Paper.pdf', byteSize: pdf.byteLength, bytes: pdf, note: '  beside it ', now })
    const second = await captureSource({ origin: 'dock', name: 'Paper.pdf', byteSize: pdf.byteLength, bytes: pdf, now })
    expect(first.ok && second.ok && first.shape === 'file' && second.shape === 'file').toBe(true)
    if (first.ok && second.ok && first.shape === 'file' && second.shape === 'file') {
      expect(first.source.id).toBe(second.source.id)
      expect(first.source.id).toMatch(/^source_file_[a-f0-9]{12}$/u)
      expect(first.note?.id).toBe(companionNoteIdForSource(first.source.id))
      expect(first.note?.body).toBe('beside it')
      expect(second.note).toBeUndefined()
      expect(first.source.readableText).toBe('')
      expect(first.source.readableExtractor).toBe('')
    }
  })

  it('gives a staged file, which has no bytes here, its own id', async () => {
    const captured = await captureSource({ origin: 'new-source', name: 'Scan.pdf', byteSize: 12, now })
    expect(captured.ok && captured.shape === 'file' ? captured.source.id : '').toMatch(/^source_[a-z0-9]{8}$/u)
    expect(captured.ok && captured.shape === 'file' ? captured.bytes : true).toBeUndefined()
  })

  it('reads the clock owner when no instant is passed', async () => {
    setClockForTests(new Date(now))
    try {
      const captured = await captureSource({ origin: 'import', name: 'Notes.txt', byteSize: 1, bytes: new TextEncoder().encode('a') })
      expect(captured.ok && captured.shape === 'file' ? captured.source.createdAt : '').toBe(now)
    } finally {
      setClockForTests(null)
    }
  })

  it('plans a web clip through the clip planner, including a clip with no page HTML', async () => {
    const captured = await captureSource({
      origin: 'extension',
      clip: { url: 'https://example.com/page', title: 'Page', now, pageHtml: '<h1>Page</h1><p>Body</p>' },
    })
    expect(captured.ok && captured.shape === 'web' ? captured.plan.source.mediaType : '').toBe('web')
    expect(captured.ok && captured.shape === 'web' ? captured.plan.source.uri : '').toBe('https://example.com/page')
  })

  it('keeps a person\'s name and project when the same file is captured again', () => {
    const existing = { ...createBlankSourceRecord({ id: 'source_file_abc', now }), name: 'My name', projectId: 'project_a', mediaType: 'text' as const, pinned: true }
    const captured = { ...existing, name: 'Paper.pdf', projectId: 'project_b', mediaType: 'pdf' as const, contentHash: 'abc', assetPath: 'assets/source_file_abc/Paper.pdf', updatedAt: now, pinned: false }
    expect(mergeCapturedFileSource(existing, captured)).toMatchObject({
      name: 'My name', projectId: 'project_a', pinned: true, mediaType: 'pdf', contentHash: 'abc', updatedAt: now,
    })
  })
})

describe('captureUrlFromDrop', () => {
  it('keeps an http link and ignores a file drag and an object link', () => {
    const data = (types: string[], values: Record<string, string>) => ({
      types,
      getData: (type: string) => values[type] ?? '',
    })
    expect(captureUrlFromDrop(data(['text/uri-list'], { 'text/uri-list': 'https://example.com/a' }))).toBe('https://example.com/a')
    expect(captureUrlFromDrop(data(['Files', 'text/uri-list'], { 'text/uri-list': 'https://example.com/a' }))).toBe('')
    expect(captureUrlFromDrop(data(['text/uri-list'], { 'text/uri-list': 'poutine://object/source_abc' }))).toBe('')
  })
})

// Shared with Swift SourceFileCapture.decision (SourceFileCaptureTests).
describe('shared source keep-decision vectors', () => {
  it.each(keepVectors.cases)('$name', async (testCase) => {
    const bytes = Uint8Array.from(testCase.head.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16))
    const result = await captureSource({ origin: 'import', name: testCase.fileName, byteSize: bytes.byteLength, bytes, now })
    expect(result.ok).toBe(testCase.keep)
    if (!result.ok || result.shape !== 'file') return
    expect(result.source.mimeType).toBe(testCase.mimeType)
    if ('mediaType' in testCase) expect(result.source.mediaType).toBe(testCase.mediaType)
  })
})
