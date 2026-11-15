import { describe, expect, it } from 'vitest'
import { foldSearch } from './textFold'
import { fuzzyReference, normalizeReferenceText } from './references'

describe('foldSearch (L10N-2)', () => {
  it.each([
    ['東京', '東京'],
    ['Émile', 'emile'],
    ['Проект', 'проект'],
    ['مشروع', 'مشروع'],
    ['Ελλάδα', 'ελλαδα'],
    ['Ölstand', 'olstand'],
    ['  Q1 — 東京 office!  ', 'q1 東京 office'],
    ['snake_case-name', 'snake case name'],
    ['İstanbul', 'istanbul'],
  ])('folds %j to %j', (input, folded) => {
    expect(foldSearch(input)).toBe(folded)
  })

  it('is what references match by, so a non-Latin name resolves', () => {
    expect(normalizeReferenceText('東京')).toBe('東京')
    expect(fuzzyReference('東京オフィス', ['東京オフィス本社', 'Paris'])).toBe('東京オフィス本社')
    expect(fuzzyReference('проект альф', ['Проект Альфа', 'Paris'])).toBe('Проект Альфа')
  })
})
