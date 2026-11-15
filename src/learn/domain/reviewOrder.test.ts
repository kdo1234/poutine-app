// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { interleaveByPage, pickMixedPractice, reviewPageKey, type PracticeCandidate } from './reviewOrder'

describe('reviewPageKey', () => {
  it('is the slug of a Learn card and the id of any other card', () => {
    expect(reviewPageKey({ id: 'c1', learnRef: 'softmax#card:c2' })).toBe('softmax')
    expect(reviewPageKey({ id: 'c2', learnRef: undefined })).toBe('card:c2')
  })
})

describe('interleaveByPage', () => {
  const page = (card: string) => card.charAt(0)

  it('never puts two cards from one page in a row when another page is left', () => {
    expect(interleaveByPage(['a1', 'a2', 'a3', 'b1', 'b2', 'c1'], page)).toEqual(['a1', 'b1', 'a2', 'b2', 'a3', 'c1'])
  })

  it('keeps the incoming order when there is nothing to fix', () => {
    expect(interleaveByPage(['a1', 'b1', 'c1'], page)).toEqual(['a1', 'b1', 'c1'])
  })

  it('falls back to repeating a page only when nothing else is left', () => {
    expect(interleaveByPage(['a1', 'a2', 'b1'], page)).toEqual(['a1', 'b1', 'a2'])
    expect(interleaveByPage(['a1', 'a2'], page)).toEqual(['a1', 'a2'])
  })
})

describe('pickMixedPractice', () => {
  const card = (id: string, step: number, strength: number): PracticeCandidate => ({ id, step, page: `${id[0]}`, strength })

  it('takes the weakest card from each step in turn, so the session spans steps', () => {
    const picked = pickMixedPractice(
      [card('a1', 1, 1), card('a2', 1, 2), card('a3', 1, 3), card('b1', 2, 5), card('c1', 3, 9), card('c2', 3, 10)],
      4,
    )
    expect(picked).toHaveLength(4)
    expect(new Set(picked)).toEqual(new Set(['a1', 'b1', 'c1', 'a2']))
  })

  it('spans at least three steps when three are available', () => {
    const many = [1, 2, 3, 4].flatMap((step) => [card(`${'abcd'[step - 1]}1`, step, step), card(`${'abcd'[step - 1]}2`, step, step + 10)])
    const picked = pickMixedPractice(many, 10)
    const steps = new Set(picked.map((id) => many.find((c) => c.id === id)!.step))
    expect(steps.size).toBeGreaterThanOrEqual(3)
  })

  it('returns fewer cards when fewer exist', () => {
    expect(pickMixedPractice([card('a1', 1, 1)], 10)).toEqual(['a1'])
  })
})
