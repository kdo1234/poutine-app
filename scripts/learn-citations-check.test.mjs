import { describe, expect, it } from 'vitest'
import { normalizeSurname, titlesMatch } from './learn-citations-check.mjs'

// Titles and surnames fold through src/domain/textFold.ts: a title in another script keeps its
// letters, so two different non-Latin titles never match as two empty strings.
describe('learn citations check folds titles in any script', () => {
  it.each([
    ['Café crème: a study', 'Cafe Creme — A Study', true],
    ['VII. On a method of computing', 'On a Method of Computing', true],
    ['東京の研究', '東京の研究', true],
    ['東京の研究', '大阪の歴史', false],
    ['Проект Альфа', 'Проект Бета', false],
  ])('%s vs %s', (a, b, expected) => {
    expect(titlesMatch(a, b)).toBe(expected)
  })

  it('keeps a surname\'s letters in any script, without spaces or digits', () => {
    expect(normalizeSurname('Müller')).toBe('muller')
    expect(normalizeSurname('Иванов')).toBe('иванов')
    expect(normalizeSurname("O'Brien 2")).toBe('obrien')
  })
})
