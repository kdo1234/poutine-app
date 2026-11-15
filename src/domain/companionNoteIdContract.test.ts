import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { companionNoteIdForSource } from './browserClipImport'

const contract = JSON.parse(readFileSync(`${import.meta.dirname}/../../shared/contracts/source-uri/companion-note-ids.json`, 'utf8')) as { cases: Array<{ sourceId: string; noteId: string }> }

describe('companion note ids (shared contract with Swift)', () => {
  it.each(contract.cases)('$sourceId gives $noteId', ({ sourceId, noteId }) => {
    expect(companionNoteIdForSource(sourceId)).toBe(noteId)
  })
})
