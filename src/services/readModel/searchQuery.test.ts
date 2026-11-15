import { describe, expect, it } from 'vitest'
import type { WorkspaceObject } from '../../domain/types'
import { nodeTestIndex, testReadModelDb } from '../../test/readModelTestDb'
import { noteRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { queryGlobalSearchRowsFromDb, queryListRows } from './queries'
import { parseSearchQuery, rankSearchMatches, searchHighlightRanges, searchHighlightTerms, trigramMatchQuery, wordMatchQuery, wordRankQuery } from './searchQuery'
import type { ListQueryInput, ReadModelListKind } from './types'
import { at as itemAt } from '../../test/at';

describe('parseSearchQuery (SQ1 D2)', () => {
  it.each([
    ['budget review', [['word', 'budget', false], ['word', 'review', true]]],
    ['"project plan" notes', [['phrase', 'project plan', false], ['word', 'notes', true]]],
    ['"plan"', [['word', 'plan', false]]],
    ['c++ c# .net', [['symbol', 'c++', false], ['symbol', 'c#', false], ['symbol', '.net', false]]],
    ['a', [['word', 'a', true]]],
    ['a plan', [['word', 'plan', true]]],
    ['C++', [['symbol', 'C++', false]]],
  ])('%s', (query, expected) => {
    expect(parseSearchQuery(query).terms.map((term) => [term.type, term.text, term.prefix])).toEqual(expected)
  })

  it('tells a blank query (no filter) from text with no term (no match)', () => {
    expect(parseSearchQuery('  ')).toEqual({ blank: true, terms: [] })
    expect(parseSearchQuery('🎉 !!')).toEqual({ blank: false, terms: [] })
  })

  it('NFC-normalises the query (FR43)', () => {
    expect(parseSearchQuery('crème').terms[0]?.text).toBe('crème')
  })

  it('quotes every term through one helper: user FTS syntax is literal text', () => {
    const [term] = parseSearchQuery('NEAR(a"b').terms
    expect(term).toMatchObject({ type: 'word' })
    expect(trigramMatchQuery({ type: 'phrase', text: 'say "hi"', prefix: false }, ['body'])).toBe('{"body"} : "say ""hi"""')
    expect(wordMatchQuery({ type: 'word', text: 'plan', prefix: true }, ['title'])).toBe('{"title"} : "plan"*')
    expect(wordMatchQuery({ type: 'symbol', text: 'c++', prefix: false }, ['title'])).toBeNull()
    expect(wordRankQuery(parseSearchQuery('budget "q3 plan" c#'))).toBe('"budget" AND "q3 plan" AND "c"')
    expect(wordRankQuery(parseSearchQuery('c++'))).toBe('"c"')
    expect(wordRankQuery(parseSearchQuery('+++'))).toBeNull()
  })
})

describe('rankSearchMatches: the in-memory ranking (X4)', () => {
  const rows = [
    { id: 'body', title: 'Groceries', body: 'the plan for budget week', day: 9 },
    { id: 'text', title: 'Unplanned budget', body: '', day: 8 },
    { id: 'words', title: 'Quarterly plan budget', body: '', day: 7 },
    { id: 'prefix', title: 'Plan budget B', body: '', day: 2 },
    { id: 'exact', title: 'Plan Budget', body: '', day: 1 },
    { id: 'cpp', title: 'C++ tips', body: '', day: 5 },
    { id: 'cats', title: 'Clock', body: 'code and cats', day: 6 },
    { id: 'none', title: 'Other', body: 'nothing', day: 3 },
  ]
  const ranked = (query: string) => rankSearchMatches(rows, query, (row) => ({ title: row.title, body: row.body }), (left, right) => right.day - left.day).map((row) => row.id)

  it('ranks exact title, title prefix, title words, title text, then body; recency only breaks ties', () => {
    expect(ranked('plan budget')).toEqual(['exact', 'prefix', 'words', 'text', 'body'])
    // A partial last word: both titles start with it, so the newer one comes first.
    expect(ranked('plan budg')).toEqual(['prefix', 'exact', 'words', 'text', 'body'])
    expect(ranked('PLÄN')).toEqual(['prefix', 'exact', 'words', 'text', 'body'])
  })

  it('matches a quoted phrase as one, ignores a 1-character term next to others and keeps a symbol whole', () => {
    expect(ranked('"budget week"')).toEqual(['body'])
    expect(ranked('plan budget x')).toEqual(ranked('plan budget'))
    expect(ranked('c++')).toEqual(['cpp'])
    expect(ranked('🎉')).toEqual([])
    expect(ranked('')).toEqual(['body', 'text', 'words', 'cats', 'cpp', 'none', 'prefix', 'exact'])
  })

  it('takes a row with no body as matched by the caller, ranked after title matches', () => {
    expect(rankSearchMatches([{ title: 'Groceries' }, { title: 'Plan' }], 'plan', (row) => ({ title: row.title })).map((row) => row.title)).toEqual(['Plan', 'Groceries'])
  })

  it('highlights the matcher\'s own terms, longest first', () => {
    expect(searchHighlightTerms('plan "q3 budget" c++ x')).toEqual(['q3 budget', 'plan', 'c++'])
    expect(searchHighlightTerms('  ')).toEqual([])
  })

  it.each([
    ['École de Paris', 'ecole', [[0, 5]]],
    ['ÉCOLE', 'école', [[0, 5]]],
    ['Cafe\u0301 au cafe', 'café', [[0, 5], [9, 13]]],
    ['the Q3 budget plan', 'plan "q3 budget"', [[4, 13], [14, 18]]],
    ['planning', 'plan planning', [[0, 8]]],
    ['nothing here', 'ecole', []],
    ['anything', '  ', []],
  ] as const)('marks %j for %j case- and accent-insensitively, longest term first', (text, query, ranges) => {
    expect(searchHighlightRanges(text, query)).toEqual(ranges)
  })
})

function searchIndex(objects: WorkspaceObject[], chats: Parameters<ReturnType<typeof nodeTestIndex>['indexWorkspace']>[1] = []) {
  const index = nodeTestIndex()
  index.indexWorkspace([], chats, objects, '/vault')
  return testReadModelDb(index)
}

const chatFixture = (remoteId: string, title: string, messageText: string) => ({ remoteId, title, updatedAt: at(3), messageText, path: `/vault/chat/${remoteId}.json`, messageCount: 1 })
const at = (day: number) => `2026-06-${String(day).padStart(2, '0')}T10:00:00.000Z`
const note = (id: string, body: string, day = 1) => noteRecordFixture({ id, body, createdAt: at(day), updatedAt: at(day) })
const globalIds = (db: ReturnType<typeof searchIndex>, query: string) => queryGlobalSearchRowsFromDb(db, query, { limit: 100 }).map((row) => row.id)
const noteIds = (db: ReturnType<typeof searchIndex>, search: string) => queryListRows(db, { kind: 'note', search, page: { limit: 100, offset: 0 } } as ListQueryInput<ReadModelListKind>).rows.map((row) => row.id).sort()

describe('keyword search relevance and matching (SQ1, SQ2)', () => {
  it('ranks an exact title hit first, above newer body mentions (SQ1: was 31 of 31)', () => {
    const newer = Array.from({ length: 30 }, (_, index) => note(`note_body${String(index).padStart(2, '0')}`, `Weekly sync\nWe talked about the budget again, item ${index}.`, 2 + (index % 25)))
    const db = searchIndex([note('note_budget', '# Budget 2027\nNumbers for next year.', 1), ...newer])
    const ids = globalIds(db, 'budget')
    expect(ids).toHaveLength(31)
    expect(ids[0]).toBe('note_budget')
    // An explicit date sort keeps the date order.
    expect(queryGlobalSearchRowsFromDb(db, 'budget', { sort: 'updated', limit: 100 }).at(-1)?.id).toBe('note_budget')
  })

  it('folds non-ASCII case and diacritics (SQ2: école, ÉCOLE, über, ΣΟΦΙΑ)', () => {
    const db = searchIndex([
      note('note_school', 'Rentrée\nΣΟΦΙΑ ÉCOLE de Paris'),
      note('note_zurich', 'Trip\nWe met in Zürich, Über alles'),
      note('note_other', 'Other\nnothing here'),
    ])
    for (const query of ['école', 'ÉCOLE', 'ecole', 'éc', 'ΣΟΦΙΑ', 'σοφια', 'École', 'ΣΟΦΙΑ École']) expect(noteIds(db, query), query).toEqual(['note_school'])
    for (const query of ['über', 'zurich', 'ZÜRICH']) expect(noteIds(db, query), query).toEqual(['note_zurich'])
    expect(globalIds(db, 'ΣΟΦΙΑ École')).toEqual(['note_school'])
  })

  it('matches a word stored decomposed with the same word typed composed, both ways (FR43)', () => {
    const db = searchIndex([note('note_nfd', 'Dessert\ncrème brûlée'), note('note_nfc', 'Café\ncrème again')])
    expect(noteIds(db, 'crème')).toEqual(['note_nfc', 'note_nfd'])
    expect(noteIds(db, 'crème')).toEqual(['note_nfc', 'note_nfd'])
    expect(noteIds(db, 'brûlée')).toEqual(['note_nfd'])
  })

  it('matches nothing for an emoji-only query and keeps c++ whole (FR44)', () => {
    const db = searchIndex([note('note_cpp', 'Lang\nWe write C++ here'), note('note_c', 'Clock\ncode and cats'), note('note_cs', 'Lang\nC# and .NET')])
    expect(noteIds(db, '🎉')).toEqual([])
    expect(globalIds(db, '🎉')).toEqual([])
    expect(noteIds(db, 'c++')).toEqual(['note_cpp'])
    expect(noteIds(db, '.net')).toEqual(['note_cs'])
    expect(noteIds(db, 'c#')).toEqual(['note_cpp', 'note_cs'])
  })

  it('shows a note result by its heading text, not the raw markdown line or body (FR45)', () => {
    const db = searchIndex([note('note_head', '## Quarterly   budget\nThe body mentions budget twice\nand more lines', 2)])
    const row = itemAt(queryGlobalSearchRowsFromDb(db, 'budget', { limit: 10 }), 0)
    expect(row.id).toBe('note_head')
    expect(row.title).toBe('Quarterly budget')
    expect(row).not.toHaveProperty('body')
    expect(String(row.title)).not.toContain('#')
  })

  it('answers phrases, stems, as-you-type prefixes and 2-character terms through the word index', () => {
    const db = searchIndex([
      note('note_phrase', 'Plan\nThe project plan for June'),
      note('note_reversed', 'Next\nPlan the next project'),
      note('note_study', 'Study\nOne study of bees'),
    ])
    expect(noteIds(db, '"project plan"')).toEqual(['note_phrase'])
    expect(noteIds(db, 'studies')).toEqual(['note_study'])
    expect(noteIds(db, 'pl')).toEqual(['note_phrase', 'note_reversed'])
    expect(noteIds(db, 'projec')).toEqual(['note_phrase', 'note_reversed'])
  })

  it('pins the global ranking order: title beats body, prefix, phrase, 1-character and symbol terms (SQ1 D2, X4)', () => {
    const db = searchIndex([
      note('note_title', '# Budget\nNumbers for next year.', 1),
      // The body says it three times: only the title weight (10 to 1) keeps the title hits first.
      note('note_body', 'Weekly sync\nBudget, budget and the budget again.', 9),
      note('note_phrase_title', '# Budget review\nQ3.', 2),
      note('note_phrase_body', 'Friday\nWe did the budget review today.', 8),
      note('note_scattered', 'Review\nA review, then the budget.', 7),
      note('note_cpp_title', '# C++ tips\nTemplates.', 3),
      note('note_cpp_body', 'Lang\nWe write C++ daily.', 6),
      note('note_cats', 'Clock\ncode and cats', 5),
      note('note_x', 'X\nThe letter x.', 4),
    ])
    // Title (weight 10) beats a newer body mention; recency only breaks ties.
    expect(globalIds(db, 'budget').slice(0, 2).sort()).toEqual(['note_phrase_title', 'note_title'])
    expect(globalIds(db, 'budget').slice(2).sort()).toEqual(['note_body', 'note_phrase_body', 'note_scattered'])
    // The last term is a prefix: a partial word ranks the same way.
    expect(globalIds(db, 'budg')).toEqual(globalIds(db, 'budget'))
    // A quoted phrase needs the words together and in order; the title hit first.
    expect(globalIds(db, '"budget review"')).toEqual(['note_phrase_title', 'note_phrase_body'])
    // A 1-character term next to others is ignored; alone it is the query.
    expect(globalIds(db, 'budget x')).toEqual(globalIds(db, 'budget'))
    expect(globalIds(db, 'x')).toContain('note_x')
    // A symbol term is one trigram phrase (c++ is not the letter c), but its letters rank: the title hit comes before the newer body hit.
    expect(globalIds(db, 'c++')).toEqual(['note_cpp_title', 'note_cpp_body'])
    expect(globalIds(db, 'c++ tips')).toEqual(['note_cpp_title'])
  })

  it('searches chats by word and, through chat_fts, by a mid-word fragment, non-ASCII case folded', () => {
    const db = searchIndex([taskRecordFixture({ id: 'task_1', name: 'Unrelated' })], [chatFixture('chat_260601_120000_0a0a', 'Réunion', 'ÉCOLE budget')])
    expect(globalIds(db, 'reunion')).toEqual(['chat_260601_120000_0a0a'])
    expect(globalIds(db, 'école')).toEqual(['chat_260601_120000_0a0a'])
    // A fragment from the middle of a word: only the trigram table finds it.
    expect(globalIds(db, 'ecol')).toEqual(['chat_260601_120000_0a0a'])
    expect(globalIds(db, 'UDGE')).toEqual(['chat_260601_120000_0a0a'])
    expect(globalIds(db, 'nion')).toEqual(['chat_260601_120000_0a0a'])
  })

  it('keeps the chat trigram entry in step with an edit and a delete', () => {
    const index = nodeTestIndex()
    index.indexWorkspace([], [chatFixture('chat_a', 'Plan', 'quarterly forecast')], [], '/vault')
    const db = () => testReadModelDb(index)
    expect(globalIds(db(), 'terly')).toEqual(['chat_a'])
    index.indexWorkspace([], [chatFixture('chat_a', 'Plan', 'monthly roadmap')], [], '/vault')
    expect(globalIds(db(), 'terly')).toEqual([])
    expect(globalIds(db(), 'nthly')).toEqual(['chat_a'])
    index.indexWorkspace([], [], [], '/vault')
    expect(globalIds(db(), 'nthly')).toEqual([])
    // FTS5 raises when the entries disagree with the owner rows.
    expect(() => index.db.run("insert into chat_fts (chat_fts, rank) values ('integrity-check', 1)")).not.toThrow()
  })
})
