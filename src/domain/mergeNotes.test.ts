import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { objectKindForId } from './objectKindConfig'
import { objectSchemas } from './objectSchemas'
import {
  extractMarkdownAssetFilenames,
  mergeNotes,
  mergeNoteBodies,
  rewriteMarkdownNoteLinks,
} from './mergeNotes'
import type { NoteRecord, PaperRecord, ProjectRecord, ReportRecord, WorkspaceObject } from './types'
import { at } from '../test/at';

const now = '2026-06-06T12:00:00.000Z'
const earlier = '2026-01-01T00:00:00.000Z'

function note(id: string, overrides: Partial<NoteRecord> = {}): NoteRecord {
  return recordWithDefaults('note', {
    id,
    body: '',
    people: [],
    createdAt: now,
    updatedAt: now,
    pinned: false,
    ...overrides,
  })
}

function page(id: string, overrides: Partial<PaperRecord> = {}): PaperRecord {
  return recordWithDefaults('paper', {
    id,
    name: 'P',
    rows: [],
    participants: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })
}

describe('mergeNotes', () => {
  describe('survivor selection', () => {
    it('picks the lexicographically smallest id', () => {
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [], now })
      expect(result.survivor.id).toBe('note_a')
    })

    it('is deterministic regardless of input order', () => {
      const notes = [note('note_c'), note('note_a'), note('note_b')]
      const r1 = mergeNotes({ notes, allObjects: [], now })
      const r2 = mergeNotes({ notes: [...notes].reverse(), allObjects: [], now })
      expect(r1.survivor.id).toBe(r2.survivor.id)
      expect(r1.deletedNoteIds).toEqual(r2.deletedNoteIds)
    })

    it('throws with fewer than 2 notes', () => {
      expect(() => mergeNotes({ notes: [note('note_a')], allObjects: [], now })).toThrow()
    })

    it('keeps the chosen note and deletes the rest in id order', () => {
      const result = mergeNotes({
        notes: [
          note('note_b', { body: 'B', taskId: 'task_b' }),
          note('note_a', { body: 'A ![a](a.webp)', taskId: 'task_a' }),
          note('note_c', { body: 'C', mergedIds: ['note_a', 'note_old'] }),
        ],
        allObjects: [],
        now,
        chosenId: 'note_c',
      })
      expect(result.survivor.id).toBe('note_c')
      expect(result.deletedNoteIds).toEqual(['note_a', 'note_b'])
      expect(result.idRedirects).toEqual({ note_a: 'note_c', note_b: 'note_c' })
      expect(result.survivor.body).toBe('C\n\n---\n\nA ![a](a.webp)\n\n---\n\nB')
      expect(result.survivor.taskId).toBe('task_a')
      expect(result.survivor.mergedIds).toEqual(['note_a', 'note_b', 'note_old'])
      expect(result.assetMoves).toEqual([{ fromNoteId: 'note_a', toNoteId: 'note_c', filename: 'a.webp' }])
    })

    it('keeps every merged note\'s tags, and no tags key when none has any', () => {
      const withTags = mergeNotes({ notes: [note('note_a', { tags: ['x'] }), note('note_b', { tags: ['y'] })], allObjects: [], now, chosenId: 'note_a' })
      expect(withTags.survivor.tags).toEqual(['x', 'y'])
      const none = mergeNotes({ notes: [note('note_a'), note('note_b')], allObjects: [], now, chosenId: 'note_a' })
      expect(none.survivor).not.toHaveProperty('tags')
    })

    it.each([
      ['sourceChatId', 'sourceChatMessageId', 'chat', 'msg'],
      ['sourcePaperId', 'sourcePaperRowId', 'paper', 'row'],
    ] as const)('keeps %s and %s as one pair', (parent, child, parentValue, childValue) => {
      const kept = mergeNotes({
        notes: [note('note_a', { [parent]: `${parentValue}_a`, [child]: `${childValue}_a` }), note('note_b', { [parent]: `${parentValue}_b`, [child]: `${childValue}_b` })],
        allObjects: [], now, chosenId: 'note_a',
      })
      expect(kept.survivor[parent]).toBe(`${parentValue}_a`)
      expect(kept.survivor[child]).toBe(`${childValue}_a`)
      const taken = mergeNotes({
        notes: [note('note_a'), note('note_b', { [parent]: `${parentValue}_b`, [child]: `${childValue}_b` })],
        allObjects: [], now, chosenId: 'note_a',
      })
      expect(taken.survivor[parent]).toBe(`${parentValue}_b`)
      expect(taken.survivor[child]).toBe(`${childValue}_b`)
    })

    it('falls back to the smallest id when the chosen id is not in the set', () => {
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [], now, chosenId: 'note_missing' })
      expect(result.survivor.id).toBe('note_a')
      expect(result.deletedNoteIds).toEqual(['note_b'])
    })
  })

  describe('body merge', () => {
    it('appends bodies in id order', () => {
      const notes = [note('note_b', { body: 'B content' }), note('note_a', { body: 'A content' })]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.body).toContain('A content')
      expect(result.survivor.body).toContain('B content')
      expect(result.survivor.body.indexOf('A content')).toBeLessThan(result.survivor.body.indexOf('B content'))
    })

    it('separates bodies with ---', () => {
      const notes = [note('note_b', { body: 'B' }), note('note_a', { body: 'A' })]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.body).toContain('\n\n---\n\n')
    })

    it('skips empty bodies', () => {
      const notes = [note('note_b', { body: '' }), note('note_a', { body: 'A' })]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.body).not.toMatch(/^---/)
      expect(result.survivor.body).toContain('A')
    })

    it('handles all-empty bodies', () => {
      const notes = [note('note_b', { body: '' }), note('note_a', { body: '   ' })]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.body).toBe('')
    })

    it('does not append a provenance block, and keeps one already in a body', () => {
      const notes = [
        note('note_b', { body: 'B\n\nMerge provenance:\n- Survivor: note_old' }),
        note('note_a', { body: 'A' }),
      ]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.body).toBe('A\n\n---\n\nB\n\nMerge provenance:\n- Survivor: note_old')
      expect(result.survivor.body).not.toContain(`Merged on ${now}`)
      expect(result.survivor.mergedIds).toEqual(['note_b'])
    })
  })

  describe('provenance', () => {
    it('returns provenance metadata', () => {
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [], now })
      expect(result.provenance).toEqual({
        mergedAt: now,
        survivorId: 'note_a',
        mergedNoteIds: ['note_b'],
      })
    })
  })

  describe('field merge', () => {
    it('uses earliest createdAt', () => {
      const notes = [note('note_b', { createdAt: now }), note('note_a', { createdAt: earlier })]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.createdAt).toBe(earlier)
    })

    it('sets updatedAt to now', () => {
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [], now })
      expect(result.survivor.updatedAt).toBe(now)
    })

    it('sets pinned = true if any note is pinned', () => {
      const notes = [note('note_b', { pinned: false }), note('note_a', { pinned: true })]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.pinned).toBe(true)
    })

    it('keeps pinned = false if no note is pinned', () => {
      const notes = [note('note_b', { pinned: false }), note('note_a', { pinned: false })]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.pinned).toBe(false)
    })

    it('unions people in id order, deduped', () => {
      const notes = [
        note('note_b', { people: ['person_2', 'person_3'] }),
        note('note_a', { people: ['person_1', 'person_2'] }),
      ]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.people).toEqual(['person_1', 'person_2', 'person_3'])
    })

    it('survivor scalar ref wins over deleted', () => {
      const notes = [
        note('note_b', { taskId: 'task_other' }),
        note('note_a', { taskId: 'task_survivor' }),
      ]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.taskId).toBe('task_survivor')
    })

    it('uses first non-empty scalar ref when survivor has none', () => {
      const notes = [
        note('note_b', { taskId: 'task_b' }),
        note('note_a', { taskId: undefined }),
      ]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.taskId).toBe('task_b')
    })

    it('appends unique non-empty sourceQuoteText values', () => {
      const notes = [
        note('note_b', { sourceQuoteText: 'quote B' }),
        note('note_a', { sourceQuoteText: 'quote A' }),
      ]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.sourceQuoteText).toContain('quote A')
      expect(result.survivor.sourceQuoteText).toContain('quote B')
    })

    it('deduplicates sourceQuoteText values', () => {
      const notes = [
        note('note_b', { sourceQuoteText: 'shared quote' }),
        note('note_a', { sourceQuoteText: 'shared quote' }),
      ]
      const result = mergeNotes({ notes, allObjects: [], now })
      expect(result.survivor.sourceQuoteText).toBe('shared quote')
    })

  })

  describe('deleted ids and redirects', () => {
    it('returns deleted note ids', () => {
      const result = mergeNotes({ notes: [note('note_c'), note('note_b'), note('note_a')], allObjects: [], now })
      expect(result.deletedNoteIds).toEqual(['note_b', 'note_c'])
    })

    it('returns id redirects mapping deleted to survivor', () => {
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [], now })
      expect(result.idRedirects).toEqual({ 'note_b': 'note_a' })
    })
  })

  describe('reference rewrite', () => {
    it('rewrites page row objectId for note-type rows', () => {
      const p = page('paper_1', {
        rows: [
          { rowId: 'row_1', type: 'note', objectId: 'note_b', height: 70 },
          { rowId: 'row_2', type: 'note', objectId: 'note_other', height: 70 },
        ],
      })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [p], now })
      const updatedPage = result.updatedReferencingObjects.find((o) => o.id === 'paper_1') as PaperRecord
      expect(updatedPage).toBeDefined()
      expect(at(updatedPage.rows, 0).objectId).toBe('note_a')
      expect(at(updatedPage.rows, 1).objectId).toBe('note_other')
    })

    it('does not touch pages with no relevant note references', () => {
      const p = page('paper_1', {
        rows: [{ rowId: 'row_1', type: 'task', objectId: 'task_x', height: 70 }],
      })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [p], now })
      expect(result.updatedReferencingObjects.find((o) => o.id === 'paper_1')).toBeUndefined()
    })

    it('updates updatedAt on changed pages', () => {
      const p = page('paper_1', {
        rows: [{ rowId: 'row_1', type: 'note', objectId: 'note_b', height: 70 }],
        updatedAt: earlier,
      })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [p], now })
      const updatedPage = result.updatedReferencingObjects.find((o) => o.id === 'paper_1') as PaperRecord
      expect(updatedPage.updatedAt).toBe(now)
    })

    it('rewrites markdown note links in other notes', () => {
      const otherNote = note('note_z', {
        body: 'see [Note B](poutine://object/note_b) for details',
      })
      const result = mergeNotes({
        notes: [note('note_b'), note('note_a')],
        allObjects: [otherNote],
        now,
      })
      const updated = result.updatedReferencingObjects.find((o) => o.id === 'note_z') as NoteRecord
      expect(updated).toBeDefined()
      expect(updated.body).toContain('poutine://object/note_a')
      expect(updated.body).not.toContain('poutine://object/note_b')
    })

    it('rewrites a report body and a project description that link a merged-away note', () => {
      const report: ReportRecord = {
        id: 'report_1',
        title: 'Weekly',
        body: 'see [Note B](poutine://object/note_b) for details',
        status: 'ok',
        createdAt: now,
        updatedAt: now,
      }
      const project: ProjectRecord = recordWithDefaults('project', {
        id: 'project_1',
        name: 'P',
        description: 'see [Note B](poutine://object/note_b) for details',
        members: [],
        createdAt: now,
        updatedAt: now,
      })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [report, project], now })
      const updatedReport = result.updatedReferencingObjects.find((o) => o.id === 'report_1') as ReportRecord | undefined
      const updatedProject = result.updatedReferencingObjects.find((o) => o.id === 'project_1') as ProjectRecord | undefined
      expect(updatedReport?.body).toContain('poutine://object/note_a')
      expect(updatedReport?.body).not.toContain('poutine://object/note_b')
      expect(updatedProject?.description).toContain('poutine://object/note_a')
      expect(updatedProject?.description).not.toContain('poutine://object/note_b')
    })

    it('rewrites a note link in a paper row body', () => {
      const paper = page('paper_1', {
        rows: [{ rowId: 'row_1', type: 'task', height: 70, body: 'see [Note B](poutine://object/note_b)' }],
      })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [paper], now })
      const updated = result.updatedReferencingObjects.find((object) => object.id === 'paper_1') as PaperRecord | undefined
      expect(updated?.rows.at(0)?.body).toContain('poutine://object/note_a')
      expect(updated?.rows.at(0)?.body).not.toContain('poutine://object/note_b')
    })

    it('rewrites a merged-away note link in every text field', () => {
      const link = 'see [Note B](poutine://object/note_b)'
      const objects = Object.values(objectSchemas).flatMap((schema) => {
        const textFields = schema.fields.filter((field) => field.type === 'text')
        if (textFields.length === 0) return []
        const record: Record<string, unknown> = { id: `${schema.kind}_mdref`, createdAt: now, updatedAt: now }
        for (const field of textFields) record[field.key] = link
        return [record as unknown as WorkspaceObject]
      })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: objects, now })
      expect(objects.length).toBeGreaterThan(0)
      for (const object of objects) {
        const kind = objectKindForId(object.id)
        if (!kind) throw new Error(`no kind for ${object.id}`)
        const updated = result.updatedReferencingObjects.find((item) => item.id === object.id) as Record<string, unknown> | undefined
        for (const field of objectSchemas[kind].fields) {
          if (field.type !== 'text') continue
          expect(updated?.[field.key], `${object.id}.${field.key}`).toContain('poutine://object/note_a')
          expect(updated?.[field.key], `${object.id}.${field.key}`).not.toContain('poutine://object/note_b')
        }
      }
    })

    it('does not rewrite structured note ids stored on another note', () => {
      const other = note('note_z', { mergedIds: ['note_b', 'note_kept'] })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [other], now })
      expect(result.updatedReferencingObjects.find((object) => object.id === 'note_z')).toBeUndefined()
    })

    it('rewrites a structured note id on a non-note', () => {
      const task = recordWithDefaults('task', {
        id: 'task_1',
        name: 'T',
        status: 'new' as const,
        assignees: [],
        urgent: false,
        sourceId: 'note_b',
        createdAt: now,
        updatedAt: now,
      })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [task], now })
      const updated = result.updatedReferencingObjects.find((object) => object.id === 'task_1') as { sourceId?: string } | undefined
      expect(updated?.sourceId).toBe('note_a')
    })

    it('does not rewrite plain text ids in markdown', () => {
      const otherNote = note('note_z', { body: 'the id is note_b' })
      const result = mergeNotes({ notes: [note('note_b'), note('note_a')], allObjects: [otherNote], now })
      expect(result.updatedReferencingObjects.find((o) => o.id === 'note_z')).toBeUndefined()
    })

    it('does not include the merging notes themselves in updatedReferencingObjects', () => {
      const result = mergeNotes({
        notes: [note('note_b', { body: 'text' }), note('note_a', { body: 'other' })],
        allObjects: [note('note_b'), note('note_a')],
        now,
      })
      const ids = result.updatedReferencingObjects.map((o) => o.id)
      expect(ids).not.toContain('note_a')
      expect(ids).not.toContain('note_b')
    })
  })
})

describe('mergeNoteBodies', () => {
  it('joins non-empty bodies with --- separator', () => {
    const notes = [note('note_a', { body: 'A' }), note('note_b', { body: 'B' })]
    const result = mergeNoteBodies(notes, 'note_a')
    expect(result).toBe('A\n\n---\n\nB')
  })

  it('skips empty bodies', () => {
    const notes = [note('note_a', { body: 'A' }), note('note_b', { body: '' })]
    const result = mergeNoteBodies(notes, 'note_a')
    expect(result).not.toMatch(/---\s*---/)
    expect(result).toContain('A')
  })
})

describe('extractMarkdownAssetFilenames', () => {
  it('extracts single-segment image sources', () => {
    expect(extractMarkdownAssetFilenames('![img](myimage.webp)')).toEqual(['myimage.webp'])
  })

  it('extracts sources from nested image links', () => {
    const body = '[![Image](thumb_img.webp)](img.webp)'
    const result = extractMarkdownAssetFilenames(body)
    expect(result).toContain('thumb_img.webp')
    // The full image the thumbnail links to is a file of the note too (a merge or clone copies it).
    expect(result).toContain('img.webp')
  })

  it('ignores http/https URLs', () => {
    expect(extractMarkdownAssetFilenames('![img](https://example.com/img.png)')).toEqual([])
  })

  it('ignores paths with slashes', () => {
    expect(extractMarkdownAssetFilenames('![img](assets/note_x/img.webp)')).toEqual([])
  })

  it('deduplicates filenames', () => {
    const body = '![a](img.webp)\n![b](img.webp)'
    expect(extractMarkdownAssetFilenames(body)).toEqual(['img.webp'])
  })
})

describe('rewriteMarkdownNoteLinks', () => {
  it('rewrites a deleted note link to survivor', () => {
    const body = '[B](poutine://object/note_b)'
    const result = rewriteMarkdownNoteLinks(body, { 'note_b': 'note_a' })
    expect(result).toBe('[B](poutine://object/note_a)')
  })

  it('does not rewrite links to non-deleted notes', () => {
    const body = '[B](poutine://object/note_x)'
    const result = rewriteMarkdownNoteLinks(body, { 'note_b': 'note_a' })
    expect(result).toBe(body)
  })

  it('handles multiple links', () => {
    const body = '[B](poutine://object/note_b) and [C](poutine://object/note_c)'
    const result = rewriteMarkdownNoteLinks(body, { 'note_b': 'note_a', 'note_c': 'note_a' })
    expect(result).toContain('poutine://object/note_a')
    expect(result).not.toContain('poutine://object/note_b')
    expect(result).not.toContain('poutine://object/note_c')
  })

  it('returns same string when no redirects', () => {
    const body = 'hello world'
    expect(rewriteMarkdownNoteLinks(body, {})).toBe(body)
  })
})
