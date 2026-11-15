import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { objectKindForId } from './objectKindConfig'
import { objectSchemas } from './objectSchemas'
import { buildProvenanceNoteBody, mergePeople } from './mergePeople'
import type { NoteRecord, PaperRecord, PersonRecord, ProjectRecord, TaskRecord, TranscriptRecord, WorkspaceObject } from './types'
import { at } from '../test/at';

const now = '2026-06-06T12:00:00.000Z'
const earlier = '2026-01-01T00:00:00.000Z'
const noVaultSettings = {}

function person(id: string, overrides: Partial<PersonRecord> = {}): PersonRecord {
  return recordWithDefaults('person', {
    id,
    firstName: '',
    lastName: '',
    createdAt: now,
    updatedAt: now,
    pinned: false,
    ...overrides,
  })
}

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id,
    name: 'Task',
    status: 'new',
    assignees: [],
    urgent: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })
}

function note(id: string, overrides: Partial<NoteRecord> = {}): NoteRecord {
  return recordWithDefaults('note', {
    id,
    body: '',
    people: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })
}

function project(id: string, overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return recordWithDefaults('project', {
    id,
    name: 'Project',
    description: '',
    members: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })
}

function transcript(id: string, overrides: Partial<TranscriptRecord> = {}): TranscriptRecord {
  return {
    id,
    name: 'Transcript',
    participants: [],
    transcript: '',
    taskSuggestions: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function page(id: string, overrides: Partial<PaperRecord> = {}): PaperRecord {
  return recordWithDefaults('paper', {
    id,
    name: 'Page',
    rows: [],
    participants: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  })
}

describe('mergePeople', () => {
  describe('survivor selection', () => {
    it('picks the lexicographically smallest id', () => {
      const result = mergePeople({ people: [person('person_b'), person('person_a')], allObjects: [], vaultSettings: noVaultSettings, now })
      expect(result.survivor.id).toBe('person_a')
    })

    it('is deterministic regardless of input order', () => {
      const people = [person('person_c'), person('person_a'), person('person_b')]
      const r1 = mergePeople({ people, allObjects: [], vaultSettings: noVaultSettings, now })
      const r2 = mergePeople({ people: [...people].reverse(), allObjects: [], vaultSettings: noVaultSettings, now })
      expect(r1.survivor.id).toBe(r2.survivor.id)
      expect(r1.deletedPersonIds).toEqual(r2.deletedPersonIds)
    })

    it('throws with fewer than 2 people', () => {
      expect(() => mergePeople({ people: [person('person_a')], allObjects: [], vaultSettings: noVaultSettings, now })).toThrow()
    })

    it('keeps the chosen person and deletes the rest in id order', () => {
      const result = mergePeople({
        people: [
          person('person_b', { firstName: '' }),
          person('person_c', { firstName: 'Bob' }),
          person('person_a', { firstName: 'Ava' }),
        ],
        allObjects: [],
        vaultSettings: noVaultSettings,
        now,
        chosenId: 'person_b',
      })
      expect(result.survivor.id).toBe('person_b')
      expect(result.survivor.firstName).toBe('Ava')
      expect(result.deletedPersonIds).toEqual(['person_a', 'person_c'])
      expect(result.idRedirects).toEqual({ person_a: 'person_b', person_c: 'person_b' })
    })

    it('falls back to the smallest id when the chosen id is not in the set', () => {
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [],
        vaultSettings: noVaultSettings,
        now,
        chosenId: 'person_missing',
      })
      expect(result.survivor.id).toBe('person_a')
      expect(result.deletedPersonIds).toEqual(['person_b'])
    })

    it('returns deleted ids and redirects', () => {
      const result = mergePeople({ people: [person('person_b'), person('person_a')], allObjects: [], vaultSettings: noVaultSettings, now })
      expect(result.deletedPersonIds).toEqual(['person_b'])
      expect(result.idRedirects).toEqual({ person_b: 'person_a' })
    })
  })

  describe('field merge', () => {
    it('uses earliest createdAt', () => {
      const result = mergePeople({
        people: [person('person_b', { createdAt: now }), person('person_a', { createdAt: earlier })],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      expect(result.survivor.createdAt).toBe(earlier)
    })

    it('sets updatedAt to now', () => {
      const result = mergePeople({
        people: [person('person_b'), person('person_a', { updatedAt: earlier })],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      expect(result.survivor.updatedAt).toBe(now)
    })

    it('OR-merges pinned', () => {
      const result = mergePeople({
        people: [person('person_b', { pinned: true }), person('person_a', { pinned: false })],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      expect(result.survivor.pinned).toBe(true)
    })

    it('OR-merges favorite', () => {
      const result = mergePeople({
        people: [person('person_b', { favorite: true }), person('person_a', { favorite: false })],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      expect(result.survivor.favorite).toBe(true)
    })

    it('keeps survivor firstName if set', () => {
      const result = mergePeople({
        people: [person('person_b', { firstName: 'Bob' }), person('person_a', { firstName: 'Alex' })],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      expect(result.survivor.firstName).toBe('Alex')
    })

    it('falls back to first non-empty firstName by id order', () => {
      const result = mergePeople({
        people: [person('person_b', { firstName: 'Bob' }), person('person_a', { firstName: '' })],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      expect(result.survivor.firstName).toBe('Bob')
    })

    it('keeps survivor lastName if set', () => {
      const result = mergePeople({
        people: [person('person_b', { lastName: 'Smith' }), person('person_a', { lastName: 'Example' })],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      expect(result.survivor.lastName).toBe('Example')
    })

    it('falls back to first non-empty lastName by id order', () => {
      const result = mergePeople({
        people: [person('person_b', { lastName: 'Smith' }), person('person_a', { lastName: '' })],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      expect(result.survivor.lastName).toBe('Smith')
    })
  })

  describe('provenance', () => {
    it('provenance content is deterministic', () => {
      const people = [
        person('person_b', { firstName: 'Bob' }),
        person('person_a', { firstName: 'Alex' }),
      ]
      const r1 = mergePeople({ people, allObjects: [], vaultSettings: noVaultSettings, now })
      const r2 = mergePeople({ people: [...people].reverse(), allObjects: [], vaultSettings: noVaultSettings, now })
      expect(r1.provenance).toEqual(r2.provenance)
    })

    it('provenance note body includes survivor and merged people', () => {
      const result = mergePeople({
        people: [
          person('person_b', { firstName: 'Bob' }),
          person('person_a', { firstName: 'Alex' }),
        ],
        allObjects: [], vaultSettings: noVaultSettings, now,
      })
      const body = buildProvenanceNoteBody(result.provenance)
      expect(body).toContain('person_a')
      expect(body).toContain('person_b')
      expect(body).toContain(now)
    })
  })

  describe('current-user rewrite', () => {
    it('rewrites current user to survivor when deleted', () => {
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [],
        vaultSettings: { currentUserId: 'person_b' },
        now,
      })
      expect(result.updatedVaultSettings).toEqual({ currentUserId: 'person_a' })
    })

    it('does not rewrite current user when pointing to survivor', () => {
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [],
        vaultSettings: { currentUserId: 'person_a' },
        now,
      })
      expect(result.updatedVaultSettings).toBeUndefined()
    })

    it('does not rewrite current user when pointing to unrelated person', () => {
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [],
        vaultSettings: { currentUserId: 'person_other' },
        now,
      })
      expect(result.updatedVaultSettings).toBeUndefined()
    })

    it('does not rewrite when currentUserId is empty', () => {
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [],
        vaultSettings: { currentUserId: '' },
        now,
      })
      expect(result.updatedVaultSettings).toBeUndefined()
    })
  })

  describe('reference rewriting', () => {
    it('rewrites and dedupes task assignees', () => {
      const t = task('task_1', { assignees: ['person_a', 'person_b'] })
      const result = mergePeople({
        people: [person('person_c'), person('person_a')],
        allObjects: [t],
        vaultSettings: noVaultSettings,
        now,
      })
      expect(result.updatedReferencingObjects).toHaveLength(0)
    })

    it('rewrites task assignees pointing to deleted person', () => {
      const t = task('task_1', { assignees: ['person_b'] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [t],
        vaultSettings: noVaultSettings,
        now,
      })
      const updated = result.updatedReferencingObjects[0] as TaskRecord
      expect(updated?.assignees).toEqual(['person_a'])
    })

    it('dedupes task assignees when survivor already present', () => {
      const t = task('task_1', { assignees: ['person_a', 'person_b'] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [t],
        vaultSettings: noVaultSettings,
        now,
      })
      const updated = result.updatedReferencingObjects[0] as TaskRecord
      expect(updated?.assignees).toEqual(['person_a'])
    })

    it('rewrites and dedupes note people', () => {
      const n = note('note_1', { people: ['person_a', 'person_b'] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [n],
        vaultSettings: noVaultSettings,
        now,
      })
      const updated = result.updatedReferencingObjects[0] as NoteRecord
      expect(updated?.people).toEqual(['person_a'])
    })

    it('rewrites project ownerId', () => {
      const p = project('project_1', { ownerId: 'person_b' })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [p],
        vaultSettings: noVaultSettings,
        now,
      })
      const updated = result.updatedReferencingObjects[0] as ProjectRecord
      expect(updated?.ownerId).toBe('person_a')
    })

    it('rewrites and dedupes project members', () => {
      const p = project('project_1', { members: ['person_a', 'person_b'] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [p],
        vaultSettings: noVaultSettings,
        now,
      })
      const updated = result.updatedReferencingObjects[0] as ProjectRecord
      expect(updated?.members).toEqual(['person_a'])
    })

    it('rewrites and dedupes transcript participants', () => {
      const t = transcript('transcript_1', { participants: ['person_a', 'person_b'] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [t],
        vaultSettings: noVaultSettings,
        now,
      })
      const updated = result.updatedReferencingObjects[0] as TranscriptRecord
      expect(updated?.participants).toEqual(['person_a'])
    })

    it('rewrites and dedupes page participants', () => {
      const p = page('paper_1', { participants: ['person_a', 'person_b'] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [p],
        vaultSettings: noVaultSettings,
        now,
      })
      const updated = result.updatedReferencingObjects[0] as PaperRecord
      expect(updated?.participants).toEqual(['person_a'])
    })

    it('does not touch objects with unrelated person references', () => {
      const t = task('task_1', { assignees: ['person_other'] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [t],
        vaultSettings: noVaultSettings,
        now,
      })
      expect(result.updatedReferencingObjects).toHaveLength(0)
    })

    it('sets updatedAt on changed objects', () => {
      const t = task('task_1', { assignees: ['person_b'], updatedAt: earlier })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [t],
        vaultSettings: noVaultSettings,
        now,
      })
      expect(result.updatedReferencingObjects[0]?.updatedAt).toBe(now)
    })

    it('does not touch unchanged objects', () => {
      const t = task('task_1', { assignees: [] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [t],
        vaultSettings: noVaultSettings,
        now,
      })
      expect(result.updatedReferencingObjects).toHaveLength(0)
    })

    it('does not touch the survivor or deleted people objects', () => {
      const p1 = person('person_a')
      const p2 = person('person_b')
      const result = mergePeople({
        people: [p1, p2],
        allObjects: [p1, p2],
        vaultSettings: noVaultSettings,
        now,
      })
      expect(result.updatedReferencingObjects).toHaveLength(0)
    })
  })

  describe('markdown person links', () => {
    it('rewrites person links in note body', () => {
      const n = note('note_1', { body: 'See (poutine://object/person_b)' })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [n],
        vaultSettings: noVaultSettings,
        now,
      })
      const updated = result.updatedReferencingObjects[0] as NoteRecord
      expect(updated?.body).toContain('person_a')
      expect(updated?.body).not.toContain('person_b')
    })

    it('rewrites a merged-away person link in every text field', () => {
      const link = 'see [Alex](poutine://object/person_b)'
      const objects = Object.values(objectSchemas).flatMap((schema) => {
        const textFields = schema.fields.filter((field) => field.type === 'text')
        if (textFields.length === 0) return []
        const record: Record<string, unknown> = { id: `${schema.kind}_mdref`, createdAt: now, updatedAt: now }
        for (const field of textFields) record[field.key] = link
        return [record as unknown as WorkspaceObject]
      })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: objects,
        vaultSettings: noVaultSettings,
        now,
      })
      expect(objects.length).toBeGreaterThan(0)
      for (const object of objects) {
        const kind = objectKindForId(object.id)
        if (!kind) throw new Error(`no kind for ${object.id}`)
        const updated = result.updatedReferencingObjects.find((item) => item.id === object.id) as Record<string, unknown> | undefined
        for (const field of objectSchemas[kind].fields) {
          if (field.type !== 'text') continue
          expect(updated?.[field.key], `${object.id}.${field.key}`).toContain('poutine://object/person_a')
          expect(updated?.[field.key], `${object.id}.${field.key}`).not.toContain('poutine://object/person_b')
        }
      }
    })

    it('does not rewrite arbitrary plain text ids', () => {
      const n = note('note_1', { body: 'The person_b was here' })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [n],
        vaultSettings: noVaultSettings,
        now,
      })
      expect(result.updatedReferencingObjects).toHaveLength(0)
    })
  })

  describe('email-keyed people (H1)', () => {
    it('records the merged ids and unions emails on the survivor', () => {
      const result = mergePeople({
        people: [
          person('person_b', { emails: ['b@example.com'], mergedIds: ['person_older'] }),
          person('person_a', { emails: ['a@example.com'] }),
        ],
        allObjects: [],
        vaultSettings: noVaultSettings,
        now,
      })
      expect(result.survivor.mergedIds).toEqual(['person_b', 'person_older'])
      expect(result.survivor.emails).toEqual(['a@example.com', 'b@example.com'])
      expect(result.survivor.primaryEmail).toBe('a@example.com')
    })

    it('rewrites nested paper row assignees and transcript suggestion assignees', () => {
      const pageWithRow = page('paper_1', { rows: [{ rowId: 'r1', type: 'task', height: 72, assigneeId: 'person_b' }] })
      const transcriptWithSuggestion = transcript('transcript_1', { taskSuggestions: [{ title: 'Follow up', assignees: ['person_b'], urgent: false }] })
      const result = mergePeople({
        people: [person('person_b'), person('person_a')],
        allObjects: [pageWithRow, transcriptWithSuggestion],
        vaultSettings: noVaultSettings,
        now,
      })
      const updatedPage = result.updatedReferencingObjects.find((object) => object.id === 'paper_1') as PaperRecord
      const updatedTranscript = result.updatedReferencingObjects.find((object) => object.id === 'transcript_1') as TranscriptRecord
      expect(at(updatedPage.rows, 0).assigneeId).toBe('person_a')
      expect(at(updatedTranscript.taskSuggestions, 0).assignees).toEqual(['person_a'])
    })
  })
})
