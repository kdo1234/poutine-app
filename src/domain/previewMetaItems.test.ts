import { describe, expect, it } from 'vitest'
import { previewMetaItems } from './previewMetaItems'

describe('previewMetaItems', () => {
  it('a true boolean shows its label', () => {
    expect(previewMetaItems('study', { known: true }).map((pill) => pill.label)).toEqual(['Known'])
  })

  it('a value shows label and value', () => {
    expect(previewMetaItems('study', { state: 'learning' }).map((pill) => pill.label)).toEqual(['State learning'])
  })

  it('an empty value shows nothing', () => {
    expect(previewMetaItems('study', { state: '', known: false })).toEqual([])
  })

  it('study shows State and Known', () => {
    expect(previewMetaItems('study', { state: 'new', known: true }).map((pill) => pill.id)).toEqual(['state', 'known'])
  })

  it('learnday shows Answers and Pages finished', () => {
    expect(previewMetaItems('learnday', { answers: 3, pages: 2 }).map((pill) => pill.label)).toEqual(['Answers 3', 'Pages finished 2'])
  })
})
