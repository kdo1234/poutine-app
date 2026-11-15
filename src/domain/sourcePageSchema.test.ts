import { describe, expect, it } from 'vitest'
import { normalizeSourcePage } from './sourcePageSchema'

describe('source page schema', () => {
  it.each([
    [{ id: 'pg_aaaa', width: 10, height: 20, ocrStatus: 'done', ocrEngine: 'ollama:qwen2.5vl:7b', ocrReason: '' }, { id: 'pg_aaaa', width: 10, height: 20, ocrStatus: 'done', ocrEngine: 'ollama:qwen2.5vl:7b' }],
    [{ id: '../x', width: 10, height: 20, ocrStatus: 'done' }, 'contains a page without a valid id.'],
    [{ id: 'pg_aaaa', width: 0, height: 20, ocrStatus: 'done' }, 'contains page pg_aaaa with an invalid width.'],
    [{ id: 'pg_aaaa', width: 10, height: 20, ocrStatus: 'read' }, 'contains page pg_aaaa with an invalid ocrStatus.'],
    [{ id: 'pg_aaaa', width: 10, height: 20, ocrStatus: 'done', ocrEngine: 'tesseract' }, 'contains page pg_aaaa with an unknown ocrEngine.'],
    [{ id: 'pg_aaaa', width: 10, height: 20, ocrStatus: 'done', ocrAt: '2026-11-12' }, 'contains page pg_aaaa with an ocrAt that is not a UTC instant.'],
    [{ id: 'pg_aaaa', width: 10, height: 20, ocrStatus: 'done', assetPath: 'x' }, 'contains page pg_aaaa with a key this version does not know: assetPath.'],
  ])('normalizes a stored page %j', (stored, expected) => {
    expect(normalizeSourcePage(stored)).toEqual(expected)
  })
})
