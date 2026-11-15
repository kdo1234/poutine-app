// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { PackConcept } from './packTypes.ts'
import { conceptMatchesFilters, searchConcepts, sortConcepts } from './conceptBrowse.ts'

function concept(patch: Partial<PackConcept> & Pick<PackConcept, 'id' | 'order'>): PackConcept {
  return {
    title: patch.id,
    kind: 'math',
    year: 2000,
    origin: '',
    needs: [],
    aliases: [],
    step: 1,
    phase: 1,
    depth: 1,
    neededBy: null,
    review: 'approved',
    tier: 'core',
    cards: [],
    exercises: [],
    code: [],
    sentence: '',
    picture: '',
    how: '',
    workedExample: '',
    nameNote: '',
    tryIt: '',
    placeholder: false,
    ...patch,
  }
}

describe('searchConcepts', () => {
  const softmax = concept({ id: 'softmax', order: 1, title: 'Softmax', how: 'Turns logits into a probability distribution.' })
  const attention = concept({
    id: 'attention',
    order: 2,
    title: 'Scaled dot-product attention',
    how: 'Uses softmax over query-key scores.',
    paper: { title: 'Attention Is All You Need', authors: ['Vaswani'], venue: '', year: 2017 },
  })
  const matmul = concept({ id: 'matmul', order: 3, title: 'Matrix multiplication', how: 'Batched @ for linear layers.' })
  const all = [softmax, attention, matmul]

  it('returns everything in original order for an empty query', () => {
    expect(searchConcepts(all, '')).toEqual(all)
    expect(searchConcepts(all, '   ')).toEqual(all)
  })

  it('matches case-insensitively, title hit ranked first', () => {
    expect(searchConcepts(all, 'SOFTMAX').map((c) => c.id)).toEqual(['softmax', 'attention'])
  })

  it('ranks a title hit above a body-only hit', () => {
    // "attention" appears in attention's title AND matmul has no mention of it,
    // but softmax's how-it-works mentions "softmax over" not "attention" — use a
    // token that hits attention's title and softmax's how-it-works body instead.
    const results = searchConcepts(all, 'softmax')
    // softmax matches its own title; attention only matches in its how-it-works body.
    expect(results.map((c) => c.id)).toEqual(['softmax', 'attention'])
  })

  it('matches paper title and authors', () => {
    expect(searchConcepts(all, 'vaswani').map((c) => c.id)).toEqual(['attention'])
    expect(searchConcepts(all, 'all you need').map((c) => c.id)).toEqual(['attention'])
  })

  it('requires every token to match (AND semantics)', () => {
    expect(searchConcepts(all, 'softmax nonexistentword')).toEqual([])
  })

  it('matches code slice source', () => {
    const withCode = concept({ id: 'bpe', order: 4, title: 'BPE', code: [{ id: 'bpe', source: 'def encode(text): ...' }] })
    expect(searchConcepts([...all, withCode], 'encode').map((c) => c.id)).toEqual(['bpe'])
  })
})

describe('conceptMatchesFilters', () => {
  const c = concept({ id: 'x', order: 1, phase: 2, step: 5, kind: 'python', year: 2017 })

  it('matches when no filters are set', () => {
    expect(conceptMatchesFilters(c, {}, 'not-started')).toBe(true)
  })

  it('filters by phase', () => {
    expect(conceptMatchesFilters(c, { phase: 2 }, 'not-started')).toBe(true)
    expect(conceptMatchesFilters(c, { phase: 1 }, 'not-started')).toBe(false)
  })

  it('filters by step', () => {
    expect(conceptMatchesFilters(c, { step: 5 }, 'not-started')).toBe(true)
    expect(conceptMatchesFilters(c, { step: 6 }, 'not-started')).toBe(false)
  })

  it('filters by status', () => {
    expect(conceptMatchesFilters(c, { status: 'done' }, 'done')).toBe(true)
    expect(conceptMatchesFilters(c, { status: 'done' }, 'in-progress')).toBe(false)
  })

  it('filters by kind', () => {
    expect(conceptMatchesFilters(c, { kind: 'python' }, 'not-started')).toBe(true)
    expect(conceptMatchesFilters(c, { kind: 'math' }, 'not-started')).toBe(false)
  })

  it('filters by year range', () => {
    expect(conceptMatchesFilters(c, { yearMin: 2010, yearMax: 2020 }, 'not-started')).toBe(true)
    expect(conceptMatchesFilters(c, { yearMin: 2018 }, 'not-started')).toBe(false)
    expect(conceptMatchesFilters(c, { yearMax: 2000 }, 'not-started')).toBe(false)
  })
})

describe('sortConcepts', () => {
  const a = concept({ id: 'a', order: 2, year: 2015 })
  const b = concept({ id: 'b', order: 1, year: 2020 })
  const c = concept({ id: 'c', order: 3, year: 1990 })

  it('sorts by path order', () => {
    expect(sortConcepts([a, b, c], 'path').map((x) => x.id)).toEqual(['b', 'a', 'c'])
  })

  it('sorts by year, breaking ties by order', () => {
    expect(sortConcepts([a, b, c], 'year').map((x) => x.id)).toEqual(['c', 'a', 'b'])
  })
})
