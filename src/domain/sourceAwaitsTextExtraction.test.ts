import { describe, expect, it } from 'vitest'
import { sourceRecord } from '../test/recordFixtures'
import { pagesAwaitingReading, sourceAwaitsTextExtraction } from './sourceAwaitsTextExtraction'
import type { SourcePage } from './types'

const file = (patch: Parameters<typeof sourceRecord>[0]) => sourceRecord({
  mediaType: 'pdf',
  assetPath: 'assets/source_file_abc/Note.pdf',
  readableText: '',
  ...patch,
})

describe('sourceAwaitsTextExtraction', () => {
  it('waits when a captured file has no extraction and no text', () => {
    expect(sourceAwaitsTextExtraction(file({}))).toBe(true)
    expect(sourceAwaitsTextExtraction(file({ mediaType: 'office' }))).toBe(true)
    expect(sourceAwaitsTextExtraction(file({ mediaType: 'email' }))).toBe(true)
    expect(sourceAwaitsTextExtraction(file({ mediaType: 'text' }))).toBe(true)
  })

  it('has no job for another file, which is stored without text', () => {
    expect(sourceAwaitsTextExtraction(file({ mediaType: 'other', assetPath: 'assets/source_file_abc/Bundle.zip' }))).toBe(false)
  })

  it('does not retry a finished extract, a failure, or text that is already there', () => {
    expect(sourceAwaitsTextExtraction(file({ extractionStatus: 'failed' }))).toBe(false)
    expect(sourceAwaitsTextExtraction(file({ extractionStatus: 'unavailable' }))).toBe(false)
    expect(sourceAwaitsTextExtraction(file({ extractionStatus: 'extracted', readableText: 'Hello' }))).toBe(false)
    expect(sourceAwaitsTextExtraction(file({ extractionStatus: 'partial', readableText: 'Hello' }))).toBe(false)
    expect(sourceAwaitsTextExtraction(file({ readableText: 'already clipped' }))).toBe(false)
    expect(sourceAwaitsTextExtraction(file({ mediaType: 'web', readableText: 'clip' }))).toBe(false)
    expect(sourceAwaitsTextExtraction(file({ mediaType: 'web', readableText: '' }))).toBe(false)
    expect(sourceAwaitsTextExtraction(file({ assetPath: '' }))).toBe(false)
  })

  it('an image source waits while a page has no reading; the Ollama pass also takes read pages', () => {
    const page = (id: string, ocrStatus: SourcePage['ocrStatus']): SourcePage => ({ id, width: 10, height: 10, ocrStatus })
    const pages = [page('pg_a1', 'done'), page('pg_b2', 'pending'), page('pg_c3', 'failed'), page('pg_d4', 'empty'), page('pg_e5', 'review')]
    expect(sourceAwaitsTextExtraction(file({ mediaType: 'image', assetPath: '', pages }))).toBe(true)
    expect(sourceAwaitsTextExtraction(file({ mediaType: 'image', assetPath: '', pages: pages.filter((entry) => entry.ocrStatus !== 'pending') }))).toBe(false)
    expect(pagesAwaitingReading({ pages }, false).map((entry) => entry.id)).toEqual(['pg_b2'])
    expect(pagesAwaitingReading({ pages }, true).map((entry) => entry.id)).toEqual(['pg_a1', 'pg_b2'])
  })
})
