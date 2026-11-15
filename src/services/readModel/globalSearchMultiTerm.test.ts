import { describe, expect, it } from 'vitest'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { queryGlobalSearchRowsFromDb } from './queries'

// PERF-SEARCH4: a multi-term global search returns the same ids in the same order as before the
// rank join and the trigram leg were rewritten (READ-1: the read model owns the search SQL).
const words = ['harbor', 'lantern', 'meadow', 'quartz', 'ember', 'willow', 'cobalt', 'ridge']

function seededIndex() {
  const index = nodeTestIndex()
  const notes = Array.from({ length: 120 }, (_, number) => noteRecordFixture({
    id: `note_${String(number).padStart(3, '0')}`,
    body: `${words[number % 8]} ${words[(number * 3 + 1) % 8]} note ${number}\n${Array.from({ length: 12 }, (_, word) => words[(number + word * (number % 5 + 1)) % 8]).join(' ')}${number % 7 === 0 ? ' harborside lanterns' : ''}`,
    updatedAt: `2026-0${1 + (number % 9)}-1${number % 10}T10:00:00.000Z`,
  }))
  const tasks = Array.from({ length: 30 }, (_, number) => taskRecordFixture({ id: `task_${String(number).padStart(3, '0')}`, name: `Task ${words[number % 8]} ${words[(number * 3) % 8]} ${number}`, projectId: `project_${number % 4}` }))
  const projects = Array.from({ length: 4 }, (_, number) => projectRecordFixture({ id: `project_${number}`, name: `Project ${words[number * 2]} ${number}` }))
  index.indexWorkspace([], [], [...projects, ...tasks, ...notes] as never, '/vault')
  return testReadModelDb(index)
}

const cases: Array<{ query: string; options: Parameters<typeof queryGlobalSearchRowsFromDb>[2] }> = [
  { query: 'harbor lantern meadow quartz', options: { limit: 20 } },
  { query: 'harbor lantern', options: { limit: 25 } },
  { query: 'harb lant mead', options: { limit: 25 } },
  { query: 'ember willow cobalt', options: { limit: 15, kinds: ['note'] } },
  { query: 'quartz ridge', options: { limit: 10, offset: 5 } },
  { query: 'lantern harbor', options: { limit: 15, sort: 'updated' } },
]

describe('multi-term global search result identity', () => {
  const db = seededIndex()
  it.each(cases.map((item) => [item.query + JSON.stringify(item.options), item] as const))('%s', (_label, item) => {
    const ids = queryGlobalSearchRowsFromDb(db, item.query, item.options).map((row) => `${row.kind}:${row.id}`)
    expect(ids).toEqual(expected[_label])
  })
})

const expected: Record<string, string[]> = {
  "harbor lantern meadow quartz{\"limit\":20}": ["note:note_080", "note:note_040", "note:note_000", "note:note_032", "note:note_072", "note:note_059", "note:note_019", "note:note_099", "note:note_024", "note:note_104", "note:note_064", "note:note_107", "note:note_067", "note:note_027", "note:note_112", "note:note_035", "note:note_115", "note:note_075", "note:note_042", "note:note_070"],
  "harbor lantern{\"limit\":25}": ["note:note_008", "note:note_088", "note:note_048", "note:note_080", "note:note_032", "note:note_040", "note:note_072", "note:note_112", "note:note_000", "note:note_024", "note:note_104", "note:note_064", "note:note_016", "note:note_096", "note:note_056", "note:note_053", "note:note_013", "note:note_093", "note:note_021", "note:note_061", "note:note_101", "note:note_089", "note:note_009", "note:note_049", "note:note_077"],
  "harb lant mead{\"limit\":25}": ["note:note_089", "note:note_098", "note:note_017", "note:note_107", "note:note_035", "note:note_044", "note:note_062", "note:note_080", "note:note_079", "note:note_097", "note:note_007", "note:note_016", "note:note_025", "note:note_115", "note:note_034", "note:note_052", "note:note_070", "note:note_069", "note:note_087", "note:note_096", "note:note_105", "note:note_015", "note:note_024", "note:note_114", "note:note_042"],
  "ember willow cobalt{\"limit\":15,\"kinds\":[\"note\"]}": ["note:note_116", "note:note_076", "note:note_036", "note:note_060", "note:note_020", "note:note_100", "note:note_044", "note:note_004", "note:note_084", "note:note_052", "note:note_012", "note:note_092", "note:note_062", "note:note_079", "note:note_069"],
  "quartz ridge{\"limit\":10,\"offset\":5}": ["note:note_063", "note:note_071", "note:note_051", "note:note_031", "note:note_111", "note:note_011", "note:note_091", "note:note_062", "note:note_022", "note:note_102"],
  "lantern harbor{\"limit\":15,\"sort\":\"updated\"}": ["note:note_089", "note:note_008", "note:note_098", "note:note_017", "note:note_107", "note:note_035", "note:note_044", "note:note_053", "note:note_062", "note:note_080", "note:note_079", "note:note_088", "note:note_097", "note:note_007", "note:note_016"],
}
