import { describe, expect, it } from 'vitest'
import { maxVaultObjectBytes } from './limits'
import { kindMergePolicy, mergeObjectFields } from './objectThreeWayMerge'
import { parseWorkspaceObject, serializeWorkspaceObject } from './objectYaml'
import { extractedTextRelativePath, placeExtractedText } from './sourceTextPlacement'
import { sourceRecord } from '../test/recordFixtures'
import type { SourceRecord } from './types'
import { utf8ByteLength } from './utf8ByteLength'

const now = '2026-11-07T15:00:00.000Z'

describe('placeExtractedText', () => {
  const source = () => sourceRecord({ id: 'source_text', mediaType: 'text', readableText: 'old' })

  it('keeps a long extract in readableText when the object file still fits', () => {
    const text = `line\n${'a'.repeat(200_000)}`
    const placed = placeExtractedText(source(), { text, status: 'extracted', reason: '', extractor: 'utf-8', extractedAt: now })
    expect(placed.sidecar).toBeNull()
    expect(placed.record.readableText).toBe(text)
    expect(placed.record.extractedTextPath).toBeUndefined()
    expect(placed.record.extractionStatus).toBe('extracted')
    const raw = serializeWorkspaceObject('source', placed.record, { preserveUnknownFrom: null })
    expect(utf8ByteLength(raw, maxVaultObjectBytes)).toBeLessThanOrEqual(maxVaultObjectBytes)
    expect((parseWorkspaceObject(raw) as SourceRecord).readableText).toBe(text)
  })

  it('keeps a prefix in the object and the whole extract beside it when the file would pass the cap', () => {
    const text = 'b'.repeat(maxVaultObjectBytes + 1000)
    const placed = placeExtractedText(source(), { text, status: 'extracted', reason: '', extractor: 'utf-8', extractedAt: now })
    const raw = serializeWorkspaceObject('source', placed.record, { preserveUnknownFrom: null })
    expect(placed.record.extractionStatus).toBe('partial')
    expect(placed.record.extractedTextPath).toBe(extractedTextRelativePath('source_text'))
    expect(placed.sidecar).toEqual({ relativePath: extractedTextRelativePath('source_text'), text })
    expect(placed.record.readableText.length).toBeGreaterThan(0)
    expect(placed.record.readableText.length).toBeLessThan(text.length)
    expect(text.startsWith(placed.record.readableText)).toBe(true)
    expect(placed.record.extractionReason).toBe(`Showing the first ${placed.record.readableText.length} characters. The rest is stored beside the source.`)
    expect(utf8ByteLength(raw, maxVaultObjectBytes)).toBeLessThanOrEqual(maxVaultObjectBytes)
    expect((parseWorkspaceObject(raw) as SourceRecord).readableText).toBe(placed.record.readableText)
  })

  it('merges readable text and lets the later extraction win only its own fields', () => {
    const policy = kindMergePolicy('source')
    const group = policy.clockGroups.find((entry) => entry.name === 'extraction')
    expect(group?.clock).toBe('extractionExtractedAt')
    expect(group?.members).toEqual(['extractionStatus', 'extractionReason', 'extractionExtractor', 'extractionExtractedAt', 'extractedTextPath'])
    expect(policy.fields.readableText).toBe('text')
    const clips = mergeObjectFields(policy, { readableText: 'Hello' }, { readableText: 'Hello\nfrom us' }, { readableText: 'Hello\nfrom them' })
    expect(clips.conflicts).toEqual([])
    expect(clips.merged.readableText).toBe('Hello\nfrom them\nfrom us')
    const base = { readableText: 'Hello', extractionStatus: 'unavailable', extractionExtractedAt: '2026-11-07T15:00:00.000Z' }
    const ours = { readableText: 'Hello\nfrom us', extractionStatus: 'extracted', extractionReason: 'ours', extractionExtractor: 'a', extractionExtractedAt: '2026-11-07T16:00:00.000Z', extractedTextPath: 'assets/source_text/extracted.txt' }
    const theirs = { readableText: 'Hello\nfrom them', extractionStatus: 'failed', extractionReason: 'theirs', extractionExtractor: 'b', extractionExtractedAt: '2026-11-07T17:00:00.000Z' }
    const extracted = mergeObjectFields(policy, base, ours, theirs)
    expect(extracted.conflicts).toEqual([])
    expect(extracted.merged.readableText).toBe('Hello\nfrom them\nfrom us')
    expect(extracted.merged.extractionStatus).toBe('failed')
    expect(extracted.merged.extractionReason).toBe('theirs')
    expect(extracted.merged.extractionExtractor).toBe('b')
    expect(extracted.merged.extractionExtractedAt).toBe('2026-11-07T17:00:00.000Z')
    expect(extracted.merged.extractedTextPath).toBeUndefined()
  })

  it('clears earlier text when extraction failed and writes no sidecar', () => {
    const placed = placeExtractedText(source(), {
      text: '',
      status: 'failed',
      reason: 'This PDF looks damaged and couldn\'t be read.',
      extractor: 'pdfjs-dist@6.4.299',
      extractedAt: now,
    })
    expect(placed.sidecar).toBeNull()
    expect(placed.record.readableText).toBe('')
    expect(placed.record.extractedTextPath).toBeUndefined()
    expect(placed.record.extractionStatus).toBe('failed')
  })
})
