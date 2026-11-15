// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { filterGlossary, sortedGlossary, type GlossaryTerm } from './glossary.ts'

const terms: GlossaryTerm[] = [
  { term: 'temperature', owner: 'temperature', line: 'Divides the logits. Low = safer, high = more random.' },
  { term: 'bias', owner: 'linear-layer', line: 'A learned additive offset.' },
  { term: 'Attention', owner: 'scaled-dot-product-attention', line: 'Weighted averaging of other tokens.' },
]

describe('sortedGlossary', () => {
  it('sorts alphabetically, case-insensitively', () => {
    expect(sortedGlossary(terms).map((t) => t.term)).toEqual(['Attention', 'bias', 'temperature'])
  })

  it('does not mutate the input', () => {
    const copy = [...terms]
    sortedGlossary(terms)
    expect(terms).toEqual(copy)
  })
})

describe('filterGlossary', () => {
  it('matches the term itself, case-insensitively', () => {
    expect(filterGlossary(terms, 'BIAS').map((t) => t.term)).toEqual(['bias'])
  })

  it('matches the de-confusion line', () => {
    expect(filterGlossary(terms, 'logits').map((t) => t.term)).toEqual(['temperature'])
  })

  it('returns everything for an empty (or whitespace) query', () => {
    expect(filterGlossary(terms, '')).toHaveLength(3)
    expect(filterGlossary(terms, '   ')).toHaveLength(3)
  })

  it('returns nothing for a query that matches no term or line', () => {
    expect(filterGlossary(terms, 'zzzznomatch')).toEqual([])
  })
})
