// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseWorkspaceObject, serializeWorkspaceObject } from '../domain/objectYaml'
import type { TranscriptRecord } from '../domain/types'
import {
  activeTaskSuggestions,
  formatTaskSuggestions,
  mergeExtractedTaskSuggestions,
  parseTaskSuggestionDraft,
  replaceTaskSuggestionAt,
  resolveTaskSuggestionAt,
} from './taskSuggestionParsing'
import { at } from '../test/at';

const compost = { title: 'Order compost', assignees: [], urgent: false }
const seeds = { title: 'Buy seeds', assignees: [], urgent: false }
const nursery = { title: 'Call the nursery', assignees: [], urgent: true }

describe('transcript task suggestion state', () => {
  it('keeps a dismissed or created suggestion in the list, hidden, and indexes the offered ones', () => {
    const text = formatTaskSuggestions([compost, seeds, nursery])
    const dismissed = resolveTaskSuggestionAt(text, 0, 'dismissed')
    const created = resolveTaskSuggestionAt(dismissed, 1, 'created')

    const all = parseTaskSuggestionDraft(created)
    expect(all).toEqual([{ ...compost, status: 'dismissed' }, seeds, { ...nursery, status: 'created' }])
    expect(activeTaskSuggestions(all)).toEqual([seeds])
    // Index 0 now names the first offered suggestion.
    expect(parseTaskSuggestionDraft(replaceTaskSuggestionAt(created, 0, { ...seeds, urgent: true }))[1]).toEqual({ ...seeds, urgent: true })
  })

  it('remembers the extracted title of an edited suggestion', () => {
    const edited = replaceTaskSuggestionAt(formatTaskSuggestions([compost]), 0, { ...compost, title: 'Order 3 bags of compost' })
    expect(parseTaskSuggestionDraft(edited)).toEqual([{ ...compost, title: 'Order 3 bags of compost', extractedTitle: 'Order compost' }])
    const editedAgain = replaceTaskSuggestionAt(edited, 0, { ...compost, title: 'Order 4 bags' })
    expect(at(parseTaskSuggestionDraft(editedAgain), 0).extractedTitle).toBe('Order compost')
  })

  it('merges an extraction into the list: only titles no suggestion holds are added', () => {
    const existing = [{ ...compost, status: 'dismissed' as const }, { ...seeds, title: 'Buy 2 seed packs', extractedTitle: 'Buy seeds' }, { ...nursery, status: 'created' as const }]
    expect(mergeExtractedTaskSuggestions(existing, [{ ...compost }, { ...seeds, title: 'buy seeds!' }, { ...nursery }])).toBeNull()
    const water = { title: 'Fix the water line', assignees: [], urgent: false }
    expect(mergeExtractedTaskSuggestions(existing, [water, { ...water, urgent: true }])).toEqual([...existing, water])
  })

  it('round-trips the status and the extracted title through the transcript file', () => {
    const record: TranscriptRecord = {
      id: 'transcript_260601_100000',
      name: 'Kickoff',
      date: '2026-06-01',
      participants: [],
      transcript: 'Hello',
      taskSuggestions: [{ ...compost, status: 'dismissed' }, { ...seeds, title: 'Buy 2 packs', extractedTitle: 'Buy seeds' }, nursery],
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      pinned: false,
      archived: false,
    }
    const parsed = parseWorkspaceObject(serializeWorkspaceObject('transcript', record, { preserveUnknownFrom: null })) as TranscriptRecord
    expect(parsed.taskSuggestions).toEqual(record.taskSuggestions)
  })
})
