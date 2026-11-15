import { describe, expect, it } from 'vitest'
import { noteRecordFixture, paperRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../test/recordFixtures'
import { rewriteReferences } from './mergeHelpers'
import { maxObjectReferenceDepth } from './objectReferenceLinks'
import { mergePersonGroup } from './personAutoMerge'
import type { PersonRecord } from './types'
import { at } from '../test/at';

const person = (id: string, patch: Partial<PersonRecord> = {}) => personRecordFixture({ id, firstName: 'Alex', lastName: 'Kim', ...patch })

describe('mergePersonGroup — the merged survivor', () => {
  it('rejects an empty group', () => {
    expect(() => mergePersonGroup([], 'person_s0000000')).toThrow('mergePersonGroup needs a non-empty group')
  })

  it('unions emails, phones and redirects, keeps the survivor\'s primary, and takes deterministic timestamps', () => {
    const survivor = person('person_s0000000', { emails: ['s@example.com', 'shared@example.com'], primaryEmail: 's@example.com', createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-05T00:00:00.000Z', mergedIds: ['person_older'] })
    const loser = person('person_l0000000', {
      firstName: 'Alexandra', emails: ['shared@example.com', 'l@example.com'], phones: ['+15550001'], organization: 'Acme', favorite: true, pinned: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z',
    })
    const merged = mergePersonGroup([loser, survivor], 'person_s0000000')
    expect(merged).toMatchObject({
      id: 'person_s0000000',
      firstName: 'Alex',
      emails: ['s@example.com', 'shared@example.com', 'l@example.com'],
      primaryEmail: 's@example.com',
      phones: ['+15550001'],
      organization: 'Acme',
      favorite: true,
      pinned: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-03-01T00:00:00.000Z',
      mergedIds: ['person_l0000000', 'person_older'],
    })
  })

  it('takes externally managed fields and provenance from the freshest [external] record', () => {
    const survivor = person('person_s0000000', { emails: ['x@example.com'], jobTitle: 'Old title', external: { source: 'rest', fetchedAt: '2026-01-01T00:00:00.000Z', managedFields: ['jobTitle'] } })
    const loser = person('person_l0000000', { emails: ['x@example.com'], jobTitle: 'New title', external: { source: 'rest', fetchedAt: '2026-05-01T00:00:00.000Z', managedFields: ['jobTitle'], externalId: 'emp-7' } })
    const merged = mergePersonGroup([survivor, loser], 'person_s0000000')
    expect(merged.jobTitle).toBe('New title')
    expect(merged.external).toEqual({ source: 'rest', fetchedAt: '2026-05-01T00:00:00.000Z', managedFields: ['jobTitle'], externalId: 'emp-7' })
  })

  it('keeps every tracker account of the group (tracker mirror, J2)', () => {
    const survivor = person('person_s0000000', { emails: ['x@example.com'], external: { source: 'rest', fetchedAt: '2026-05-01T00:00:00.000Z', trackerAccounts: ['jira-a:1'] } })
    const loser = person('person_l0000000', { emails: ['x@example.com'], external: { trackerAccounts: ['jira-b:2', 'jira-a:1'] } })
    const plain = person('person_p0000000', { emails: ['x@example.com'] })
    expect(mergePersonGroup([survivor, loser, plain], 'person_s0000000').external).toEqual({ source: 'rest', fetchedAt: '2026-05-01T00:00:00.000Z', trackerAccounts: ['jira-a:1', 'jira-b:2'] })
    expect(mergePersonGroup([plain, loser], 'person_p0000000').external).toEqual({ trackerAccounts: ['jira-a:1', 'jira-b:2'] })
    expect(mergePersonGroup([
      person('person_s0000000', { external: { trackerAccounts: ['z-acct', 'm-acct'] } }),
      person('person_l0000000', { external: { trackerAccounts: ['a-acct'] } }),
    ], 'person_s0000000').external?.trackerAccounts).toEqual(['a-acct', 'm-acct', 'z-acct'])
  })
})

describe('rewriteReferences — every place an object names a person', () => {
  const redirects = { person_l0000000: 'person_s0000000' }
  const stamp = '2026-07-01T00:00:00.000Z'

  it('rewrites flat lists (deduped), scalar ids, nested paper rows, transcript suggestions and markdown links', () => {
    const task = rewriteReferences(taskRecordFixture({ assignees: ['person_l0000000', 'person_s0000000', 'person_other'] }), redirects, stamp)
    expect(task).toMatchObject({ assignees: ['person_s0000000', 'person_other'], updatedAt: stamp })
    expect(rewriteReferences(projectRecordFixture({ ownerId: 'person_l0000000', members: ['person_l0000000'] }), redirects, stamp)).toMatchObject({ ownerId: 'person_s0000000', members: ['person_s0000000'] })
    const paper = rewriteReferences(paperRecordFixture({ participants: ['person_l0000000'], rows: [{ rowId: 'r1', type: 'task', height: 72, assigneeId: 'person_l0000000' }] }), redirects, stamp) as { rows: Array<{ assigneeId?: string }>; participants: string[] }
    expect(at(paper.rows, 0).assigneeId).toBe('person_s0000000')
    expect(paper.participants).toEqual(['person_s0000000'])
    const transcript = rewriteReferences(transcriptRecordFixture({ taskSuggestions: [{ title: 'Do it', assignees: ['person_l0000000'], urgent: false }] }), redirects, stamp) as { taskSuggestions: Array<{ assignees: string[] }> }
    expect(at(transcript.taskSuggestions, 0).assignees).toEqual(['person_s0000000'])
    const note = rewriteReferences(noteRecordFixture({ people: ['person_l0000000'], body: 'Ask [Alex](poutine://object/person_l0000000).' }), redirects, stamp) as { body: string; people: string[] }
    expect(note.body).toBe('Ask [Alex](poutine://object/person_s0000000).')
    expect(note.people).toEqual(['person_s0000000'])
  })

  it('returns the same object when nothing references a merged-away id, and never moves updatedAt backwards', () => {
    const untouched = taskRecordFixture({ assignees: ['person_other'] })
    expect(rewriteReferences(untouched, redirects, stamp)).toBe(untouched)
    const newer = rewriteReferences(taskRecordFixture({ assignees: ['person_l0000000'], updatedAt: '2026-09-01T00:00:00.000Z' }), redirects, stamp)
    expect(newer.updatedAt).toBe('2026-09-01T00:00:00.000Z')
  })
})

describe('mergePersonGroup — field rules one by one', () => {
  const survivorId = 'person_s0000000'
  const survivor = (patch: Partial<PersonRecord> = {}) => person(survivorId, { emails: ['x@example.com'], createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z', ...patch })
  const loser = (patch: Partial<PersonRecord> = {}) => person('person_l0000000', { emails: ['x@example.com'], createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z', ...patch })

  it('takes names from the survivor, or the first non-blank one when the survivor has none', () => {
    expect(mergePersonGroup([loser({ firstName: 'Taylor', lastName: 'Loser' }), survivor({ firstName: 'Sam', lastName: '' })], survivorId)).toMatchObject({ firstName: 'Sam', lastName: 'Loser' })
    expect(mergePersonGroup([survivor({ firstName: '  ', lastName: '' }), loser({ firstName: 'Taylor', lastName: 'Loser' })], survivorId)).toMatchObject({ firstName: 'Taylor', lastName: 'Loser' })
    expect(mergePersonGroup([survivor({ firstName: 'Sam', lastName: undefined }), loser({ lastName: 'Loser' })], survivorId).lastName).toBe('Loser')
  })

  it('is a favorite or pinned if any member is, and archived only if every member is', () => {
    const plain = { favorite: false, pinned: false, archived: false }
    expect(mergePersonGroup([survivor(plain), loser({ ...plain, favorite: true })], survivorId)).toMatchObject({ favorite: true, pinned: false, archived: false })
    expect(mergePersonGroup([survivor({ favorite: 1 as unknown as boolean }), loser(plain)], survivorId).favorite).toBe(false)
    expect(mergePersonGroup([survivor({ pinned: 1 as unknown as boolean }), loser(plain)], survivorId).pinned).toBe(false)
    expect(mergePersonGroup([survivor({ archived: 1 as unknown as boolean }), loser({ archived: 1 as unknown as boolean })], survivorId).archived).toBe(false)
    expect(mergePersonGroup([survivor(plain), loser({ ...plain, pinned: true })], survivorId)).toMatchObject({ favorite: false, pinned: true })
    expect(mergePersonGroup([survivor({ archived: true }), loser({ archived: false })], survivorId).archived).toBe(false)
    expect(mergePersonGroup([survivor({ archived: true }), loser({ archived: true })], survivorId).archived).toBe(true)
  })

  it('takes the latest updatedAt of three, and a loser\'s job title when the survivor has none', () => {
    const third = person('person_t0000000', { emails: ['x@example.com'], createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-01-15T00:00:00.000Z' })
    const merged = mergePersonGroup([survivor({ updatedAt: '2026-02-01T00:00:00.000Z' }), loser({ updatedAt: '2026-06-01T00:00:00.000Z', jobTitle: 'Lead' }), third], survivorId)
    expect(merged.updatedAt).toBe('2026-06-01T00:00:00.000Z')
    expect(merged.jobTitle).toBe('Lead')
  })

  it('takes the earliest createdAt and latest updatedAt, ignoring blanks', () => {
    const merged = mergePersonGroup([survivor({ createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z' }), loser({ createdAt: '', updatedAt: '2026-03-01T00:00:00.000Z' })], survivorId)
    expect(merged).toMatchObject({ createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z' })
  })

  it('leaves out empty lists and blank optional text, and keeps the first organization and title', () => {
    const merged = mergePersonGroup([survivor({ organization: ' ', jobTitle: '' }), loser({ organization: 'Acme', jobTitle: '' })], survivorId)
    expect(merged.organization).toBe('Acme')
    expect('jobTitle' in merged).toBe(false)
    expect('phones' in merged).toBe(false)
    expect('external' in merged).toBe(false)
    expect(merged.mergedIds).toEqual(['person_l0000000'])
    const noEmails = mergePersonGroup([person(survivorId, { emails: [] }), person('person_l0000000', { emails: [] })], survivorId)
    expect('emails' in noEmails).toBe(false)
    expect('primaryEmail' in noEmails).toBe(false)
  })

  it('keeps the survivor\'s own primary email, else the first merged address', () => {
    expect(mergePersonGroup([survivor({ emails: [], primaryEmail: undefined }), loser({ emails: ['l@example.com'] })], survivorId).primaryEmail).toBe('l@example.com')
    expect(mergePersonGroup([loser({ emails: ['l@example.com'] }), survivor({ emails: ['s@example.com', 'x@example.com'] })], survivorId).primaryEmail).toBe('s@example.com')
  })

  it('never redirects the survivor to itself, and dedupes phones and redirects', () => {
    const merged = mergePersonGroup([survivor({ mergedIds: ['person_old'], phones: ['+1'] }), loser({ mergedIds: [survivorId, 'person_old'], phones: ['+1', '+2'] })], survivorId)
    expect(merged.mergedIds).toEqual(['person_l0000000', 'person_old'])
    expect(merged.phones).toEqual(['+1', '+2'])
    expect(mergePersonGroup([survivor()], survivorId).mergedIds).toBeUndefined()
  })

  it('uses the freshest [external] record for managed names, and ignores empty [external] tables and unmanaged or blank values', () => {
    const managed = (fetchedAt: string, extra: Partial<PersonRecord> = {}) => ({ external: { source: 'rest', fetchedAt, managedFields: ['firstName', 'lastName', 'organization'] }, ...extra })
    const merged = mergePersonGroup([
      survivor({ firstName: 'Sam', lastName: 'Survivor', organization: 'Old', ...managed('2026-01-01T00:00:00.000Z') }),
      loser({ firstName: 'Samuel', lastName: '  ', organization: 'NewCo', ...managed('2026-06-01T00:00:00.000Z') }),
      person('person_m0000000', { emails: ['x@example.com'], firstName: 'Ignored', external: {} }),
    ], survivorId)
    expect(merged).toMatchObject({ firstName: 'Samuel', lastName: 'Survivor', organization: 'NewCo' })
    expect(merged.external).toEqual({ source: 'rest', fetchedAt: '2026-06-01T00:00:00.000Z', managedFields: ['firstName', 'lastName', 'organization'] })
    expect(mergePersonGroup([survivor({ firstName: 'Sam', ...managed('2026-06-01T00:00:00.000Z') }), loser({ firstName: 'Taylor', ...managed('2026-01-01T00:00:00.000Z') })], survivorId).firstName).toBe('Sam')
    expect(mergePersonGroup([
      survivor({ lastName: 'Survivor', ...managed('2026-01-01T00:00:00.000Z') }),
      loser({ lastName: 'Taylor', ...managed('2026-06-01T00:00:00.000Z') }),
    ], survivorId).lastName).toBe('Taylor')
    expect(mergePersonGroup([survivor({ external: {} }), loser({})], survivorId).external).toBeUndefined()
    const unmanaged = mergePersonGroup([survivor({ firstName: 'Sam', external: { source: 'rest', fetchedAt: '2026-06-01T00:00:00.000Z' } }), loser({ firstName: 'Taylor' })], survivorId)
    expect(unmanaged.firstName).toBe('Sam')
  })

  it('orders two losers by survivor rank when the survivor\'s name is blank', () => {
    const earlier = person('person_e0000000', { firstName: 'Riley', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })
    const later = person('person_l0000000', { firstName: 'Taylor', createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' })
    expect(mergePersonGroup([survivor({ firstName: '   ' }), later, earlier], survivorId).firstName).toBe('Riley')
  })

  it('keeps only real tracker account strings', () => {
    const merged = mergePersonGroup([survivor({ external: { trackerAccounts: ['jira:1', '', 7 as unknown as string] } }), loser({ external: { trackerAccounts: 'jira:2' as unknown as string[] } })], survivorId)
    expect(merged.external).toEqual({ trackerAccounts: ['jira:1'] })
  })
})

describe('rewriteReferences — edges', () => {
  const redirects = { person_l0000000: 'person_s0000000' }
  const stamp = '2026-07-01T00:00:00.000Z'

  it('does nothing without redirects, and leaves unrelated markdown and plain text alone', () => {
    const task = taskRecordFixture({ assignees: ['person_l0000000'] })
    expect(rewriteReferences(task, {}, stamp)).toBe(task)
    const note = noteRecordFixture({ body: 'See [Other](poutine://object/person_other) and person_l0000000 in prose.', people: [] })
    expect(rewriteReferences(note, redirects, stamp)).toBe(note)
  })

  it('never rewrites the object\'s own id or its own mergedIds', () => {
    const loserRecord = person('person_l0000000', { mergedIds: ['person_l0000000'], managerId: 'person_l0000000' } as Partial<PersonRecord>)
    const rewritten = rewriteReferences(loserRecord, redirects, stamp) as PersonRecord & { managerId: string }
    expect(rewritten.id).toBe('person_l0000000')
    expect(rewritten.mergedIds).toEqual(['person_l0000000'])
    expect(rewritten.managerId).toBe('person_s0000000')
  })

  it('dedupes only lists of person ids, and walks nested values down to a fixed depth', () => {
    const task = taskRecordFixture({ labels: ['x', 'x'], assignees: ['person_l0000000'] } as never) as unknown as { labels: string[] }
    expect((rewriteReferences(task as never, redirects, stamp) as unknown as { labels: string[] }).labels).toEqual(['x', 'x'])
    const deep = (depth: number): unknown => (depth === 0 ? 'person_l0000000' : { next: deep(depth - 1) })
    const shallow = rewriteReferences(taskRecordFixture({ nested: deep(maxObjectReferenceDepth) } as never), redirects, stamp) as unknown as { nested: unknown }
    expect(JSON.stringify(shallow.nested)).toContain('person_s0000000')
    const tooDeep = taskRecordFixture({ nested: deep(maxObjectReferenceDepth + 2) } as never)
    expect(rewriteReferences(tooDeep, redirects, stamp)).toBe(tooDeep)
  })

  it('rewrites an object whose only reference is a markdown link, and dedupes only all-id lists', () => {
    const note = rewriteReferences(noteRecordFixture({ people: [], body: 'Ask [Alex](poutine://object/person_l0000000).' }), redirects, stamp) as { body: string; updatedAt: string }
    expect(note.body).toBe('Ask [Alex](poutine://object/person_s0000000).')
    expect(note.updatedAt).toBe(stamp)
    const mixed = rewriteReferences(taskRecordFixture({ tags: ['person_l0000000', 'person_s0000000', 'x', 'x'] } as never), redirects, stamp) as unknown as { tags: string[] }
    expect(mixed.tags).toEqual(['person_s0000000', 'person_s0000000', 'x', 'x'])
    const deepList = (depth: number): unknown => (depth === 0 ? ['person_l0000000'] : [deepList(depth - 1)])
    const tooDeep = taskRecordFixture({ nested: deepList(maxObjectReferenceDepth + 2) } as never)
    expect(rewriteReferences(tooDeep, redirects, stamp)).toBe(tooDeep)
  })

  it('stamps an object whose updatedAt is missing or older with the merge stamp', () => {
    const older = rewriteReferences(taskRecordFixture({ assignees: ['person_l0000000'], updatedAt: '2026-01-01T00:00:00.000Z' }), redirects, stamp)
    expect(older.updatedAt).toBe(stamp)
  })
})

describe('mergePersonGroup keys it does not know', () => {
  const custom = (id: string, fields: Record<string, unknown>) => person(id, fields as Partial<PersonRecord>)
  const merged = (survivor: PersonRecord, ...losers: PersonRecord[]) => mergePersonGroup([survivor, ...losers], survivor.id) as unknown as Record<string, unknown>

  it('fills an empty one on the survivor from the first later person that has it', () => {
    const result = merged(
      custom('person_s0000000', { nickname: '', team: null }),
      custom('person_l0000001', { nickname: 'Al', team: undefined, plugin: { owner: 'contacts' } }),
      custom('person_l0000002', { nickname: 'Other', team: 'Blue', plugin: { owner: 'later' } }),
    )
    expect(result.nickname).toBe('Al')
    expect(result.team).toBe('Blue')
    expect(result.plugin).toEqual({ owner: 'contacts' })
  })

  it('keeps the survivor\'s own value, zero and false included', () => {
    const result = merged(custom('person_s0000000', { nickname: 'Sam', score: 0, active: false }), custom('person_l0000001', { nickname: 'Al', score: 9, active: true }))
    expect(result).toMatchObject({ nickname: 'Sam', score: 0, active: false })
  })

  it('skips a later person\'s empty value', () => {
    const result = merged(custom('person_s0000000', {}), custom('person_l0000001', { nickname: '' }), custom('person_l0000002', { nickname: null }), custom('person_l0000003', { nickname: 'Found' }))
    expect(result.nickname).toBe('Found')
    expect('team' in merged(custom('person_s0000000', {}), custom('person_l0000001', { team: '' }))).toBe(false)
    expect(merged(custom('person_s0000000', {}), custom('person_l0000001', { score: 0 })).score).toBe(0)
  })

  it('never copies a loser\'s invalid fields this way', () => {
    const result = merged(person('person_s0000000'), custom('person_l0000001', { invalidFields: { a: 'b' } }))
    expect(result.invalidFields).toBeUndefined()
  })
})
