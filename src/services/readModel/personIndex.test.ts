import { describe, expect, it } from 'vitest'
import { noteRecordFixture, paperRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../../test/recordFixtures'
import { deleteReadModelRows, installReadModelSchema, upsertReadModelRows } from './index'
import { queryObjectReferrers } from './objectRefs'
import {
  personFuzzyCandidateLimit,
  queryPeopleMentionedIn,
  queryPeopleWithEmails,
  queryPersonCandidatesByIds,
  queryPersonContextPage,
  queryPersonFullNameHolders,
  queryPersonIdsForEmail,
  queryPersonNameMatches,
  queryPersonRedirects,
  queryPersonRoster,
  queryPersonTrackerAccounts,
} from './personIndex'
import type { SqlParam } from './sqlConnection'
import { nodeTestIndex, testReadModelDb, type TestReadModelDb } from '../../test/readModelTestDb'

async function emptyReadModelDb(): Promise<TestReadModelDb> {
  const index = nodeTestIndex()
  installReadModelSchema(testReadModelDb(index))
  return testReadModelDb(index)
}

describe('person email index (person_emails)', () => {
  it('indexes every normalized email of a person and finds the owner by any address', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_alex', emails: ['alex@example.com', 'alex@kim.dev'], primaryEmail: 'alex@example.com' }), 'person/person_alex.toml')
    expect(queryPersonIdsForEmail(db, 'Alex@Example.com')).toEqual(['person_alex'])
    expect(queryPersonIdsForEmail(db, 'alex@kim.dev')).toEqual(['person_alex'])
    expect(queryPersonIdsForEmail(db, 'nobody@example.com')).toEqual([])
    expect(queryPersonIdsForEmail(db, 'not an email')).toEqual([])
  })

  it('replaces a person\'s rows on reindex and clears them on delete', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_alex', emails: ['old@example.com'] }), 'person/person_alex.toml')
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_alex', emails: ['new@example.com'] }), 'person/person_alex.toml')
    expect(queryPersonIdsForEmail(db, 'old@example.com')).toEqual([])
    expect(queryPersonIdsForEmail(db, 'new@example.com')).toEqual(['person_alex'])
    deleteReadModelRows(db, 'person', { id: 'person_alex' })
    expect(queryPersonIdsForEmail(db, 'new@example.com')).toEqual([])
  })

  it('keeps an address held by several people instead of failing the upsert', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_b', emails: ['team@example.com'] }), 'person/person_b.toml')
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_a', emails: ['team@example.com', 'a@example.com'] }), 'person/person_a.toml')
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_c', emails: ['c@example.com'] }), 'person/person_c.toml')
    expect(queryPersonIdsForEmail(db, 'team@example.com')).toEqual(['person_a', 'person_b'])
    expect(queryPeopleWithEmails(db, ['team@example.com', 'c@example.com']).map((row) => row.id)).toEqual(['person_a', 'person_b', 'person_c'])
  })
})

describe('person roster and by-id candidates', () => {
  it('lists people with names, emails (primary first) and favorite', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_b', firstName: 'Bo', lastName: '', favorite: true, emails: ['bo@example.com', 'b@example.com'], primaryEmail: 'bo@example.com' }), 'person/person_b.toml')
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_a', firstName: 'Al', lastName: 'Kim' }), 'person/person_a.toml')
    expect(queryPersonRoster(db)).toEqual([
      expect.objectContaining({ id: 'person_a', firstName: 'Al', lastName: 'Kim', emails: [], favorite: false }),
      expect.objectContaining({ id: 'person_b', firstName: 'Bo', lastName: '', emails: ['bo@example.com', 'b@example.com'], favorite: true }),
    ])
    expect(queryPersonCandidatesByIds(db, ['person_b', 'person_missing', 'person_b']).map((row) => row.id)).toEqual(['person_b'])
    expect(queryPersonCandidatesByIds(db, [])).toEqual([])
  })
})

describe('person name matches (the resolver steps, as bounded SQL)', () => {
  async function namedPeople() {
    const db = await emptyReadModelDb()
    const people = [
      personRecordFixture({ id: 'person_jose', firstName: 'José', lastName: 'Núñez', emails: ['jnunez@example.com'] }),
      personRecordFixture({ id: 'person_jose2', firstName: 'jose', lastName: 'nunez' }),
      personRecordFixture({ id: 'person_jo', firstName: 'Jo', lastName: 'Park' }),
      personRecordFixture({ id: 'person_mara', firstName: 'Mara', lastName: 'Stone' }),
      personRecordFixture({ id: 'person_mei', firstName: '美玲', lastName: '王' }),
    ]
    for (const person of people) upsertReadModelRows(db, 'person', person, `person/${person.id}.toml`)
    return db
  }
  const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id)

  it('answers exact full names and first names from the folded keys (accents, case and spaces folded)', async () => {
    const db = await namedPeople()
    const fullName = queryPersonNameMatches(db, '  JOSE   nuñez ')
    expect(ids(fullName.name)).toEqual(['person_jose', 'person_jose2'])
    expect(fullName.prefix).toEqual([])
    expect(ids(queryPersonNameMatches(db, 'josé').firstName)).toEqual(['person_jose', 'person_jose2'])
    expect(ids(queryPersonNameMatches(db, '美玲').firstName)).toEqual(['person_mei'])
  })

  it('answers name-token prefixes only when no exact step matched, and fuzzy candidates only when no prefix did', async () => {
    const db = await namedPeople()
    expect(ids(queryPersonNameMatches(db, 'jos').prefix)).toEqual(['person_jose', 'person_jose2'])
    expect(ids(queryPersonNameMatches(db, 'pa').prefix)).toEqual(['person_jo'])
    expect(ids(queryPersonNameMatches(db, 'jose n').prefix)).toEqual(['person_jose', 'person_jose2'])
    expect(ids(queryPersonNameMatches(db, 'sto').prefix)).toEqual(['person_mara'])
    expect(queryPersonNameMatches(db, 'j').prefix).toEqual([])
    // "Mra" (3 code points, distance 1 from "mara") shares only padded trigrams with it.
    expect(ids(queryPersonNameMatches(db, 'mra').fuzzy)).toContain('person_mara')
    // An email local part is a fuzzy token too.
    expect(ids(queryPersonNameMatches(db, 'jnunes').fuzzy)).toContain('person_jose')
    expect(queryPersonNameMatches(db, 'zz')).toEqual({ name: [], firstName: [], prefix: [], fuzzy: [] })
    expect(queryPersonNameMatches(db, '')).toEqual({ name: [], firstName: [], prefix: [], fuzzy: [] })
  })

  it('keeps the name keys and fuzzy tokens in step with reindex and delete', async () => {
    const db = await namedPeople()
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_mara', firstName: 'Marta', lastName: 'Stone' }), 'person/person_mara.toml')
    expect(queryPersonNameMatches(db, 'mara').firstName).toEqual([])
    expect(ids(queryPersonNameMatches(db, 'marta').firstName)).toEqual(['person_mara'])
    deleteReadModelRows(db, 'person', { id: 'person_mara' })
    expect(queryPersonNameMatches(db, 'marta')).toEqual({ name: [], firstName: [], prefix: [], fuzzy: [] })
    expect(queryPersonNameMatches(db, 'marat').fuzzy).toEqual([])
    // The external-content FTS index still matches its content rows.
    expect(() => db.run(`INSERT INTO "person_fuzzy_fts" ("person_fuzzy_fts") VALUES ('integrity-check')`)).not.toThrow()
  })

  it('bounds the fuzzy candidates, closest and favourites first', async () => {
    const db = await emptyReadModelDb()
    for (let n = 0; n < personFuzzyCandidateLimit + 20; n += 1) {
      upsertReadModelRows(db, 'person', personRecordFixture({ id: `person_k${String(n).padStart(4, '0')}`, firstName: 'Mira', lastName: '', favorite: n === personFuzzyCandidateLimit + 10 }), `person/person_k${n}.toml`)
    }
    const fuzzy = queryPersonNameMatches(db, 'mxra').fuzzy
    expect(fuzzy).toHaveLength(personFuzzyCandidateLimit)
    // The one favourite is kept (the fuzzy step resolves a tie to it), though its id sorts last.
    expect(fuzzy.filter((person) => person.favorite).map((person) => person.id)).toEqual([`person_k0${personFuzzyCandidateLimit + 10}`])
  })

  it('binds a long text in bounded statements and still returns the best people across its chunks', async () => {
    const db = await namedPeople()
    let widest = 0
    const counting = { ...db, conn: { ...db.conn, all: (sql: string, params?: readonly SqlParam[]) => { widest = Math.max(widest, params?.length ?? 0); return db.conn.all(sql, params) } } }
    // 4,000 filler words and addresses put the mentioned people in different chunks (900 per statement).
    const filler = Array.from({ length: 4_000 }, (_, index) => `filler${index} nobody${index}@example.com`)
    const text = ['Jo', ...filler, 'jnunez@example.com', '美玲'].join(' ')
    expect(ids(queryPeopleMentionedIn(counting, text, 10))).toEqual(['person_jo', 'person_jose', 'person_mei'])
    expect(ids(queryPeopleMentionedIn(counting, text, 2))).toEqual(['person_jo', 'person_jose'])
    expect(widest).toBeGreaterThan(0)
    expect(widest).toBeLessThanOrEqual(1_000)
  })

  it('finds the holders of folded full names, the people a text mentions and the first page of everyone', async () => {
    const db = await namedPeople()
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_fav', firstName: 'Zed', lastName: 'Other', favorite: true }), 'person/person_fav.toml')
    expect(queryPersonFullNameHolders(db, ['José Núñez', 'Nobody Here', 'mara stone'])).toEqual({ 'jose nunez': ['person_jose', 'person_jose2'], 'mara stone': ['person_mara'] })
    expect(ids(queryPeopleMentionedIn(db, 'Ask Jo and jnunez@example.com about 美玲', 10))).toEqual(['person_jo', 'person_jose', 'person_mei'])
    expect(ids(queryPeopleMentionedIn(db, 'Ask Jo and jnunez@example.com about 美玲', 2))).toEqual(['person_jo', 'person_jose'])
    expect(queryPeopleMentionedIn(db, '', 10)).toEqual([])
    expect(ids(queryPersonContextPage(db, 3))).toEqual(['person_fav', 'person_jo', 'person_jose'])
  })
})

describe('person merge redirects (person_merged_ids)', () => {
  it('resolves a merged-away id to its survivor', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_e_hamzehcbg6r4c754', emails: ['a@example.com'], mergedIds: ['person_alex_kim', 'person_k3v9q2m7'] }), 'person/person_e_hamzehcbg6r4c754.toml')
    expect(queryPersonRedirects(db, ['person_alex_kim', 'person_k3v9q2m7', 'person_other'])).toEqual({
      person_alex_kim: 'person_e_hamzehcbg6r4c754',
      person_k3v9q2m7: 'person_e_hamzehcbg6r4c754',
    })
  })
})

describe('person references (generic object_refs)', () => {
  it('answers "who references these people" for flat fields, nested rows, task suggestions and markdown links', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'task', taskRecordFixture({ id: 'task_1', assignees: ['person_loser', 'person_b'] }), 'task/task_1.toml')
    upsertReadModelRows(db, 'project', projectRecordFixture({ id: 'project_1', ownerId: 'person_loser', members: [] }), 'project/project_1.toml')
    upsertReadModelRows(db, 'paper', paperRecordFixture({ id: 'paper_1', rows: [{ rowId: 'r1', type: 'task', height: 72, assigneeId: 'person_loser' }] }), 'paper/paper_1.toml')
    upsertReadModelRows(db, 'transcript', transcriptRecordFixture({ id: 'transcript_1', taskSuggestions: [{ title: 'Do it', assignees: ['person_loser'], urgent: false }] }), 'transcript/transcript_1.toml')
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_1', body: 'Ask [Kim](poutine://object/person_loser).' }), 'note/note_1.md')
    upsertReadModelRows(db, 'note', noteRecordFixture({ id: 'note_2', body: '[x](poutine://object/person_other)' }), 'note/note_2.md')
    expect(queryObjectReferrers(db, ['person_loser'])).toEqual([
      { kind: 'note', id: 'note_1' },
      { kind: 'paper', id: 'paper_1' },
      { kind: 'project', id: 'project_1' },
      { kind: 'task', id: 'task_1' },
      { kind: 'transcript', id: 'transcript_1' },
    ])
    deleteReadModelRows(db, 'task', { id: 'task_1' })
    expect(queryObjectReferrers(db, ['person_loser']).map((row) => row.id)).toEqual(['note_1', 'paper_1', 'project_1', 'transcript_1'])
  })

  it('keeps no person-only reference table (object_refs is the one reverse-reference index)', async () => {
    const db = await emptyReadModelDb()
    expect(db.all('SELECT name FROM sqlite_master WHERE name = \'person_refs\'')).toEqual([])
  })
})

describe('person tracker accounts (person_tracker_accounts)', () => {
  it('indexes [external] trackerAccounts by key prefix and clears them on reindex and delete', async () => {
    const db = await emptyReadModelDb()
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_ana', external: { trackerAccounts: ['jira-acme_atlassian_net:557058:ana', 'jira-other_example:ana'] } }), 'person/person_ana.toml')
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_bo', external: { source: 'rest', trackerAccounts: ['jira-acme_atlassian_net:557058:bo'] } }), 'person/person_bo.toml')
    expect(queryPersonTrackerAccounts(db, 'jira-acme_atlassian_net:')).toEqual([
      { account: 'jira-acme_atlassian_net:557058:ana', personId: 'person_ana' },
      { account: 'jira-acme_atlassian_net:557058:bo', personId: 'person_bo' },
    ])
    upsertReadModelRows(db, 'person', personRecordFixture({ id: 'person_ana' }), 'person/person_ana.toml')
    expect(queryPersonTrackerAccounts(db, 'jira-')).toEqual([{ account: 'jira-acme_atlassian_net:557058:bo', personId: 'person_bo' }])
    deleteReadModelRows(db, 'person', { id: 'person_bo' })
    expect(queryPersonTrackerAccounts(db, 'jira-')).toEqual([])
  })
})
