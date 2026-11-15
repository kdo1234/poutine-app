import { beforeAll, describe, expect, it } from 'vitest'
import type { WorkspaceObject } from '../../domain/types'
import type { PoutineIndex } from '../sqliteIndex'
import { nodeTestIndex, recordingConnection, sqlRows, testReadModelDb, type TestReadModelDb } from '../../test/readModelTestDb'
import { parseSearchQuery } from './searchQuery'
import { readModelDb } from './vaultScope'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../../test/recordFixtures'
import { queryGlobalSearchRowsFromDb, queryListRows } from './queries'
import type { ListQueryInput, ReadModelGlobalSearchOptions, ReadModelListKind } from './types'
import { at as itemAt } from '../../test/at';

/**
 * Search on a generated vault (a few hundred objects with overlapping words, mixed case,
 * digits and short terms), against a reference written in JS: a term of 3+ characters matches
 * as a substring of the object's own text (the trigram tables), and any term matches a word
 * of it (the word index: the query's last word as a prefix, the others whole). List search
 * answers exactly the reference for every searched kind; global search is one set-based,
 * per-branch-bounded query whose pages are the unbounded union's.
 */

const words = ['harbor', 'Lantern', 'meadow', 'QUARTZ', 'ember', 'willow', 'cobalt', 'ridge', 'saffron', 'tundra', 'velvet', 'zephyr', 'orchid', 'basalt', 'hollow']

function phrase(seed: number, length: number) {
  return Array.from({ length }, (_, position) => `${words[(seed * 7 + position * 11) % words.length]}${(seed + position) % 5 === 0 ? String((seed * 3 + position) % 97) : ''}`).join(' ')
}

function at(seed: number) {
  return `2026-0${1 + (seed % 9)}-${String(1 + (seed % 27)).padStart(2, '0')}T${String(seed % 24).padStart(2, '0')}:00:00.000Z`
}

function generatedObjects(): WorkspaceObject[] {
  const objects: WorkspaceObject[] = []
  for (let index = 0; index < 12; index += 1) {
    objects.push(projectRecordFixture({ id: `project_g${index}`, name: phrase(index, 2), description: phrase(index + 40, 6), createdAt: at(index), updatedAt: at(index + 1) }))
    objects.push(personRecordFixture({ id: `person_g${index}`, firstName: words[index % words.length], lastName: itemAt(words, (index * 5) % words.length).toUpperCase(), createdAt: at(index), updatedAt: at(index + 2) }))
  }
  for (let index = 0; index < 160; index += 1) {
    objects.push(taskRecordFixture({
      id: `task_g${String(index).padStart(3, '0')}`,
      name: phrase(index, 3 + (index % 4)),
      projectId: index % 3 === 0 ? `project_g${index % 12}` : undefined,
      assignees: index % 4 === 0 ? [`person_g${index % 12}`] : [],
      archived: index % 17 === 0,
      createdAt: at(index),
      updatedAt: at(index + 3),
    }))
    objects.push(noteRecordFixture({
      id: `note_g${String(index).padStart(3, '0')}`,
      body: `${phrase(index + 7, 4)}\n${phrase(index + 9, 25)}`,
      projectId: index % 5 === 0 ? `project_g${index % 12}` : undefined,
      people: index % 6 === 0 ? [`person_g${index % 12}`] : [],
      createdAt: at(index + 5),
      updatedAt: at(index + 6),
    }))
  }
  for (let index = 0; index < 30; index += 1) {
    objects.push(transcriptRecordFixture({ id: `transcript_g${index}`, name: phrase(index + 3, 2), transcript: phrase(index + 11, 60), participants: [`person_g${index % 12}`], createdAt: at(index), updatedAt: at(index + 4) }))
  }
  return objects
}

const queries = ['harbor', 'HARBOR', 'lant', 'ern', 'eado', 'quartz ridge', 'ember willow 12', 'co', 'o', '7', '42', 'zzz', 'saffron tundra velvet', 'llow', 'ha rb', 'basalt hollow orchid', 'ember3']
const listKinds: ReadModelListKind[] = ['task', 'note', 'project', 'person', 'transcript']

let nodeIndex: PoutineIndex
let node: TestReadModelDb
const objects = generatedObjects()

beforeAll(() => {
  nodeIndex = nodeTestIndex()
  nodeIndex.indexWorkspace([], [], objects, '/vault')
  node = testReadModelDb(nodeIndex)
})

/** The searchable text of an object of the list kinds (its FTS columns), lower-cased. */
function ownText(object: WorkspaceObject): string {
  const record = object as unknown as Record<string, unknown>
  return ['name', 'body', 'description', 'firstName', 'lastName', 'transcript'].map((key) => typeof record[key] === 'string' ? record[key] : '').join('\n').toLowerCase()
}

/** The reference answer: every term of `search` matches `text` (see the file comment). */
function referenceMatches(text: string, search: string): boolean {
  const tokens = text.match(/[\p{L}\p{N}]+/gu) ?? []
  const { blank, terms } = parseSearchQuery(search)
  if (blank) return true
  return terms.length > 0 && terms.every((term) => {
    const needle = term.text.toLowerCase()
    return ([...needle].length >= 3 && text.includes(needle)) || tokens.some((token) => term.prefix ? token.startsWith(needle) : token === needle)
  })
}

describe('FTS5 search on a generated vault', () => {
  it('runs the trigram tables with remove_diacritics and matches them by MATCH, never LIKE', () => {
    expect(String(node.get('SELECT sql FROM sqlite_master WHERE name = ?', ['note_fts'])?.sql)).toMatch(/tokenize='trigram remove_diacritics 1'/u)
    const recorder = recordingConnection(nodeIndex.db)
    const db = readModelDb(recorder.conn, nodeIndex.vaultId)
    queryListRows(db, { kind: 'note', search: 'harbor co', page: { limit: 5, offset: 0 } } as unknown as ListQueryInput<ReadModelListKind>)
    queryGlobalSearchRowsFromDb(db, 'harbor co', {})
    expect(recorder.statements.filter((statement) => /\bMATCH \?/u.test(statement.sql)).length).toBeGreaterThan(1)
    expect(recorder.statements.filter((statement) => /\bLIKE\b/u.test(statement.sql))).toEqual([])
  })

  it('lists exactly the reference rows for every search', () => {
    let matched = 0
    for (const kind of listKinds) {
      for (const search of queries) {
        const input = { kind, search, filters: { archive: 'withArchived' }, includeRelatedNameMatches: false, page: { limit: 1000, offset: 0 } } as unknown as ListQueryInput<ReadModelListKind>
        const actual = queryListRows(node, input)
        expect(actual.error, `${kind} ${search}`).toBeUndefined()
        const expected = objects.filter((object) => object.id.startsWith(`${kind}_`) && referenceMatches(ownText(object), search)).map((object) => object.id).sort()
        expect(actual.rows.map((row) => row.id).sort(), `${kind} "${search}"`).toEqual(expected)
        matched += expected.length
      }
    }
    // The fixture exercises real matches, not only empty results.
    expect(matched).toBeGreaterThan(500)
  })

  it('answers global search from the trigram index: no correlated subquery per owner row', () => {
    const recorder = recordingConnection(nodeIndex.db)
    queryGlobalSearchRowsFromDb(readModelDb(recorder.conn, nodeIndex.vaultId), 'harbor ember', { archive: 'withArchived' })
    const search = recorder.statements.find((statement) => statement.sql.includes('UNION ALL'))
    expect(search).toBeDefined()
    const plan = sqlRows(node, `EXPLAIN QUERY PLAN ${search!.sql}`, search!.params).map((row) => String(row.detail))
    expect(plan.filter((detail) => /CORRELATED/u.test(detail))).toEqual([])
    // Every FTS table is read through its full-text index (M: a MATCH constraint), never scanned.
    const virtual = plan.filter((detail) => /VIRTUAL TABLE/u.test(detail))
    expect(virtual.filter((detail) => !/INDEX \d+:M/u.test(detail))).toEqual([])
    expect(virtual.length).toBeGreaterThan(10)
  })

  it('answers every page exactly as the unbounded union would', () => {
    // The oracle: a limit beyond every row cuts no branch, so it is the union with no per-branch LIMIT.
    const everything = (db: typeof node, query: string, options: ReadModelGlobalSearchOptions) => queryGlobalSearchRowsFromDb(db, query, { ...options, limit: 100000, offset: 0 })
    const pages: ReadModelGlobalSearchOptions[] = [
      { limit: 1 }, { limit: 3, offset: 5 }, { limit: 7, offset: 40 }, { limit: 50, offset: 100 }, { limit: 5, offset: 100000 },
      { limit: 4, offset: 9, sort: 'created', direction: 'asc' }, { limit: 6, offset: 2, archive: 'archived' }, { limit: 12, offset: 3, archive: 'withArchived', kinds: ['note', 'transcript', 'project'] },
    ]
    let nonEmpty = 0
    for (const db of [node]) {
      for (const query of [...queries, '']) {
        for (const options of pages) {
          const all = everything(db, query, options)
          const offset = options.offset ?? 0
          const expected = all.slice(offset, offset + (options.limit ?? 100))
          expect(queryGlobalSearchRowsFromDb(db, query, options), `"${query}" ${JSON.stringify(options)}`).toEqual(expected)
          if (expected.length) nonEmpty += 1
        }
      }
    }
    expect(nonEmpty).toBeGreaterThan(50)
  })

  it('bounds every kind\'s branch with its own LIMIT', () => {
    const recorder = recordingConnection(nodeIndex.db)
    queryGlobalSearchRowsFromDb(readModelDb(recorder.conn, nodeIndex.vaultId), 'harbor', { limit: 10, offset: 5 })
    const search = recorder.statements.find((statement) => statement.sql.includes('UNION ALL'))
    expect(search).toBeDefined()
    // One branch per kind: its rows, cut to the page's limit + offset in its own ORDER BY.
    const branches = search!.sql.match(/SELECT \* FROM \(SELECT '\w+' AS "kind"/gu) ?? []
    expect(branches.length).toBeGreaterThan(5)
    expect(search!.sql.match(/ LIMIT \?\)/gu)?.length).toBe(branches.length)
    expect(search!.params.filter((param) => param === 15)).toHaveLength(branches.length)
  })
})
