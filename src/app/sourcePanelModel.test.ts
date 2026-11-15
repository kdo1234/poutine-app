import { describe, expect, it, vi } from 'vitest'
import { embeddingMaxChunks, embeddingSourceMaxChars } from '../services/readModel/embeddingSource'
import {
  documentMetadataRows,
  sourceAssetPreview,
  sourceDefaultTab,
  sourceFileOnlyTarget,
  sourceSizeLabel,
  sourceDocumentTabs,
  sourceHiddenFormFields,
  sourceNoTextSentence,
  sourceTypeFilterChoices,
  sourceTypeLabel,
  sourcePanelModel,
  sourceReadableNotice,
  sourceScreenshotPreview,
  sourceSearchLimitNote,
  sourceShownLink,
  documentRelatedSectionModels,
} from './sourcePanelModel'
import { objectSchemas } from '../domain/objectSchemas'
import { sourceTextNotReady } from '../domain/sourceChatChip'
import { noteRecordFixture, projectRecordFixture, sourceRecordFixture, taskRecordFixture, sourceRecord } from '../test/recordFixtures'
import { testVaultReadModelOf } from '../test/readModelTestUtils'
import { testReadModelView } from '../test/readModelTestClient'
import { at } from '../test/at';

describe('sourcePanelModel', () => {
  it('labels the seven source types for the list filter and the form menu', () => {
    expect(sourceTypeFilterChoices.map((choice) => choice.label)).toEqual(['All types', 'Web', 'PDF', 'Text', 'Email', 'Image', 'Office', 'Other'])
    expect(sourceTypeLabel('pdf')).toBe('PDF')
    const field = objectSchemas.source.fields.find((item) => item.key === 'mediaType')
    expect(field?.ui.optionLabels?.pdf).toBe('PDF')
    expect(sourceTextNotReady).not.toBe(sourceNoTextSentence)
  })

  it('shows an archive or audio file as its name, type and size with Show File, and no empty Readable tab (SRC-U7)', () => {
    const zip = sourceRecord({ id: 'source_zip', mediaType: 'other', uri: '', canonicalUri: '', originalFileName: 'photos.zip', assetPath: 'assets/source_zip/photos.zip', mimeType: 'application/zip', byteSize: 48_000, readableText: '' })
    expect(sourceDocumentTabs(zip).map((tab) => tab.id)).toEqual(['original', 'metadata', 'linked'])
    expect(sourceDefaultTab(zip)).toBe('original')
    expect(sourceFileOnlyTarget(zip)).toMatchObject({ relativePath: 'assets/source_zip/photos.zip', fileName: 'photos.zip', kind: null })
    expect(sourceAssetPreview(zip)).toBeNull()
    expect(sourceSizeLabel(zip)).toBe('48 KB')
    expect(documentMetadataRows(zip)).toEqual(expect.arrayContaining([['Size', '48 KB'], ['File', 'photos.zip']]))
    expect(sourceSizeLabel({ byteSize: Number.NaN })).toBe('')
    expect(sourceFileOnlyTarget(sourceRecord({ id: 'source_img', mediaType: 'image', assetPath: 'assets/source_img/a.png' }))).toBeNull()
    expect(sourceFileOnlyTarget(sourceRecord({ id: 'source_web', mediaType: 'web', assetPath: '' }))).toBeNull()
  })

  it('shows a PDF tab only for a PDF, and no original tab for a blank web source', () => {
    const blank = sourceRecord({ id: 'source_blank', mediaType: 'web', uri: '', canonicalUri: '', originalFileName: '', assetPath: '', screenshotPath: '' })
    expect(sourceDocumentTabs(blank).map((tab) => tab.id)).toEqual(['readable', 'metadata', 'linked'])
    const pdf = sourceRecord({ id: 'source_pdf', mediaType: 'pdf', uri: '', canonicalUri: '', originalFileName: 'guide.pdf', assetPath: 'assets/source_pdf/guide.pdf' })
    expect(sourceDocumentTabs(pdf).map((tab) => tab.id)).toEqual(['original', 'readable', 'pdf', 'metadata', 'linked'])
    expect(sourceDefaultTab(pdf)).toBe('pdf')
    // An image source shows page 1 (D2); it has no asset path (D3).
    const image = sourceRecord({ id: 'source_image', mediaType: 'image', uri: '', canonicalUri: '', originalFileName: 'photo.png', mimeType: 'image/jpeg', pages: [{ id: 'pg_first0', width: 4, height: 3, ocrStatus: 'pending' }, { id: 'pg_second', width: 4, height: 3, ocrStatus: 'pending' }] })
    expect(sourceDocumentTabs(image).map((tab) => tab.id)).not.toContain('pdf')
    expect(sourceDocumentTabs(image).map((tab) => tab.id)).not.toContain('readable')
    expect(sourceDefaultTab(image)).toBe('original')
    const email = sourceRecord({ id: 'source_email', mediaType: 'email', uri: '', canonicalUri: '', originalFileName: 'note.eml', assetPath: 'assets/source_email/note.eml' })
    expect(sourceDocumentTabs(email).map((tab) => tab.id)).toEqual(['original', 'readable', 'metadata', 'linked'])
    expect(sourceAssetPreview(email)).toBeNull()
    expect(sourceAssetPreview(pdf)?.kind).toBe('pdf')
    expect(sourceAssetPreview(image)).toMatchObject({ kind: 'image', relativePath: 'assets/source_image/pg_first0.jpg', fileName: 'photo.png' })
    expect(sourceAssetPreview(pdf)?.relativePath).toBe('assets/source_pdf/guide.pdf')
  })

  it('uses one sentence until a reason is stored, and does not cap text at the search window', () => {
    const empty = sourceRecord({ id: 'source_empty', mediaType: 'pdf', readableText: '', extractionReason: '' })
    expect(sourceReadableNotice(empty, '')).toBe(sourceNoTextSentence)
    expect(sourceNoTextSentence).not.toMatch(/pending|coming|will be|failed|not yet/iu)
    const failed = sourceRecord({ id: 'source_failed', mediaType: 'pdf', readableText: '', extractionReason: 'This PDF looks damaged and couldn\'t be read.' })
    expect(sourceReadableNotice(failed, '')).toBe('This PDF looks damaged and couldn\'t be read.')
    const image = sourceRecord({ id: 'source_image', mediaType: 'image', readableText: '', extractionReason: '1 of 1 pages waiting for text.' })
    expect(sourceReadableNotice(image, '')).toBe('1 of 1 pages waiting for text.')
    const text = 'a'.repeat(embeddingSourceMaxChars + 1)
    expect(sourceSearchLimitNote(text, false)).toBe(`Search by meaning reads only the first ${embeddingMaxChunks} chunks of this text. The rest is found by its words.`)
    expect(sourceSearchLimitNote('short', false)).toBeNull()
    expect(sourceSearchLimitNote('short', true)).toContain('first 8 chunks')
    expect(sourceReadableNotice(sourceRecord({ id: 'source_long', readableText: 'prefix', extractionReason: 'Showing the first 6 characters. The rest is stored beside the source.' }), text)).toBeNull()
  })

  it('shows the canonical link, not a vault path, and hides the type menu fields a file cannot fill', () => {
    const web = sourceRecord({ id: 'source_web', mediaType: 'web', uri: 'https://example.test/page?utm_source=ad', canonicalUri: '', screenshotPath: 'assets/source_web/screenshot.png' })
    expect(sourceShownLink(web)).toBe('https://example.test/page')
    expect(sourceScreenshotPreview(web)?.kind).toBe('image')
    expect(sourceScreenshotPreview(web)?.fileName).toBe('screenshot.png')
    const pdf = sourceRecord({ id: 'source_pdf', mediaType: 'pdf', uri: '', canonicalUri: '', originalFileName: '', assetPath: 'assets/source_pdf/guide.pdf', contentHash: 'abc', readableHtmlPath: 'assets/source_pdf/readable.html', screenshotPath: 'assets/source_pdf/screenshot.png' })
    const metadata = documentMetadataRows(pdf).flat().join('\n')
    expect(metadata).not.toContain('assets/')
    expect(metadata).toContain('guide.pdf')
    expect(metadata).toContain('PDF')
    expect(metadata).not.toContain(pdf.id)
    expect(metadata).not.toContain('abc')
    expect(sourceHiddenFormFields(pdf)).toEqual(['mediaType', 'uri', 'canonicalUri'])
    expect(sourceHiddenFormFields(web)).toEqual(['mediaType'])
  })

  it('builds draft values, title, validation errors, and metadata rows', () => {
    const record = sourceRecord({ id: 'source_1', mediaType: 'web', createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', name: 'Stored', uri: 'https://example.test/original', canonicalUri: 'https://example.test/canonical', readableExtractedAt: '2026-06-05T12:00:00.000Z', pageCount: 12 })
    const draftField = vi.fn((id, field, fallback) => id === record.id && field === 'name' ? 'Draft name' : fallback)

    const model = sourcePanelModel(record, { draftField })

    expect(model).toMatchObject({
      draft: {
      name: 'Draft name',
      mediaType: 'web',
      uri: 'https://example.test/original',
      canonicalUri: 'https://example.test/canonical',
      },
    })
    expect(model.title).toBe('Draft name')
    expect(model.fieldErrors).toEqual({})
    expect(documentMetadataRows(record)).toEqual(expect.arrayContaining([
      ['Link', 'https://example.test/canonical'],
      ['Pages', '12'],
      ['Type', 'Web'],
    ]))
  })

  it('queries no capped project list (project references resolve over the whole vault)', async () => {
    const index = await testVaultReadModelOf([
      projectRecordFixture({ id: 'project_launch', name: 'Launch project' }),
      projectRecordFixture({ id: 'project_other', name: 'Other project' }),
    ])

    const model = sourcePanelModel(sourceRecord({ id: 'source_1', name: 'Source', mediaType: 'web', uri: 'https://example.test', createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', projectId: 'project_launch' }), {
      draftField: vi.fn((_id, _field, fallback) => fallback),
      readModel: testReadModelView(index),
      today: '2026-06-27',
    })

    // Real index has Launch project; this model does not read a project list.
    expect(model.draft).toEqual({
      name: 'Source',
      mediaType: 'web',
      uri: 'https://example.test',
      canonicalUri: '',
    })
    expect(model.title).toBe('Source')
    expect(JSON.stringify(model)).not.toContain('Launch project')
  })

  it('builds linked task and note sections from registry configs (a real read model: only objects linked to this source)', async () => {
    const record = sourceRecordFixture({ id: 'source_1' })
    const index = await testVaultReadModelOf([
      record,
      taskRecordFixture({ id: 'task_linked', sourceId: 'source_1' }),
      taskRecordFixture({ id: 'task_unrelated', sourceId: 'source_other' }),
      noteRecordFixture({ id: 'note_linked', sourceId: 'source_1' }),
      noteRecordFixture({ id: 'note_unrelated' }),
    ])

    const models = documentRelatedSectionModels(record, {
      readModel: testReadModelView(index),
      taskFilters: {},
      noteFilters: {},
      configs: [
        { relatedKind: 'note', heading: 'Notes', filterLabel: 'Filter notes' },
        { relatedKind: 'task', heading: 'Tasks', filterLabel: 'Filter tasks' },
      ],
    })

    expect(models.map((model) => [model.relatedKind, model.records.map((item) => item.id), model.total])).toEqual([
      ['task', ['task_linked'], 1],
      ['note', ['note_linked'], 1],
    ])
    expect(at(models, 0).hiddenPreviewContext).toEqual({ kind: 'source', id: record.id })
  })
})



describe('image source pages', () => {
  it('an image source with pages has an Original tab (the page viewer) and opens on it', () => {
    const record = sourceRecord({ mediaType: 'image', readableText: '', assetPath: '', pages: [{ id: 'pg_aaaaaa', width: 1, height: 1, ocrStatus: 'done' }] })
    expect(sourceDocumentTabs(record).map((tab) => tab.id)).toContain('original')
    expect(sourceDefaultTab(record)).toBe('original')
  })
})
