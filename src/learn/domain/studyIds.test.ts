// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { formatLearnRef, isPositionalLearnRef, isValidSlug, parseLearnRef, studyIdForSlug, validateStudyIds } from './studyIds'

describe('studyIdForSlug', () => {
  it('drops hyphens and prefixes with study_', () => {
    expect(studyIdForSlug('scaled-dot-product-attention')).toBe('study_scaleddotproductattention')
  })

  it('handles a slug with no hyphens', () => {
    expect(studyIdForSlug('softmax')).toBe('study_softmax')
  })

  it('rejects an invalid slug', () => {
    expect(() => studyIdForSlug('Not_A_Slug')).toThrow()
  })
})

describe('isValidSlug', () => {
  it('accepts lowercase letters, digits, and hyphens', () => {
    expect(isValidSlug('kv-cache-2')).toBe(true)
  })

  it('rejects uppercase or underscores', () => {
    expect(isValidSlug('KV_cache')).toBe(false)
  })
})

describe('validateStudyIds', () => {
  it('passes for distinct slugs with distinct ids', () => {
    expect(validateStudyIds(['softmax', 'layernorm', 'bpe'])).toEqual([])
  })

  it('flags two slugs colliding once hyphens are dropped', () => {
    const issues = validateStudyIds(['ab-cde', 'abc-de'])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('study_abcde')
  })
})

describe('learnRef', () => {
  it('formats and parses round-trip by stable card id', () => {
    const formatted = formatLearnRef({ slug: 'softmax', cardId: 'why-subtract-max' })
    expect(formatted).toBe('softmax#card:why-subtract-max')
    expect(parseLearnRef(formatted)).toEqual({ slug: 'softmax', cardId: 'why-subtract-max' })
  })

  it('returns null for malformed refs, including the old positional form', () => {
    expect(parseLearnRef('softmax')).toBeNull()
    expect(parseLearnRef('softmax#card:')).toBeNull()
    expect(parseLearnRef('#card:x')).toBeNull()
    expect(parseLearnRef('softmax#0')).toBeNull()
  })

  it('rejects an invalid slug or card id when formatting', () => {
    expect(() => formatLearnRef({ slug: 'Bad Slug', cardId: 'x' })).toThrow()
    expect(() => formatLearnRef({ slug: 'softmax', cardId: 'Bad Id' })).toThrow()
  })

  it('recognizes the old positional form so those cards can be discarded', () => {
    expect(isPositionalLearnRef('softmax#3')).toBe(true)
    expect(isPositionalLearnRef('softmax#card:why')).toBe(false)
    expect(isPositionalLearnRef('softmax#term:x:forward')).toBe(false)
  })
})
