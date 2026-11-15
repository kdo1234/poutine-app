import { describe, expect, it } from 'vitest'
import { createBlankSourceRecord, createWebClipSourceRecord } from './sourceCreation'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from './objectYaml'

describe('source creation helpers', () => {
  it('creates a blank manual source with canonical defaults', () => {
    const record = createBlankSourceRecord({ id: 'source_manual', now: '2026-06-18T12:00:00.000Z' })

    expect(record).toMatchObject({
      id: 'source_manual',
      name: '',
      mediaType: 'web',
      uri: '',
      createdAt: '2026-06-18T12:00:00.000Z',
      updatedAt: '2026-06-18T12:00:00.000Z',
      pinned: false,
      archived: false,
    })
  })

  it('creates a browser clip source with readable and screenshot metadata', () => {
    const record = createWebClipSourceRecord({
      id: 'source_example_12345678',
      title: 'Example',
      url: 'https://example.test/page',
      canonicalUri: 'https://example.test/page',
      contentHash: 'abc123',
      now: '2026-06-18T12:00:00.000Z',
      readableHtmlPath: 'assets/source_example_12345678/readable_html.html',
      readableMarkdownPath: 'assets/source_example_12345678/readable_md.md',
      readableText: 'Selected text',
      screenshotHash: 'screenshot123',
      screenshotPath: 'assets/source_example_12345678/screenshot.webp',
      screenshotThumbPath: 'assets/source_example_12345678/screenshot_thumb.webp',
    })

    expect(record).toMatchObject({
      id: 'source_example_12345678',
      name: 'Example',
      mediaType: 'web',
      uri: 'https://example.test/page',
      canonicalUri: 'https://example.test/page',
      contentHash: 'abc123',
      readableExtractor: 'browser-clipper',
      readableExtractedAt: '2026-06-18T12:00:00.000Z',
      readableText: 'Selected text',
      screenshotHash: 'screenshot123',
    })
  })

  it('serializes helper output through the canonical source serializer', () => {
    const record = createWebClipSourceRecord({
      id: 'source_example_12345678',
      title: 'Example',
      url: 'https://example.test/page',
      canonicalUri: 'https://example.test/page',
      contentHash: 'abc123',
      now: '2026-06-18T12:00:00.000Z',
      readableMarkdownPath: 'assets/source_example_12345678/readable_md.md',
    })

    const serialized = serializeWorkspaceObject('source', record, { preserveUnknownFrom: null })
    expect(serialized).toContain('format = "poutine.source.v1"')
    expect(serialized).toContain('readableExtractor = "browser-clipper"')
    expect(parseWorkspaceObjectForKind(serialized, 'source')).toMatchObject({
      id: record.id,
      name: record.name,
      mediaType: record.mediaType,
      uri: record.uri,
      canonicalUri: record.canonicalUri,
      contentHash: record.contentHash,
      readableExtractor: record.readableExtractor,
      readableExtractedAt: record.readableExtractedAt,
      readableMarkdownPath: record.readableMarkdownPath,
    })
  })
})
