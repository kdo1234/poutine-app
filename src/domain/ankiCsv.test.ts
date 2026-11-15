import { describe, expect, it } from 'vitest'
import { ankiCardsToCsv, ankiCardsWithFront, parseAnkiCsv } from './ankiCsv'
import { normalizedTags } from './taskNoteTags'

describe('Anki CSV', () => {
  it('tags round trip as a list through a space-separated column', () => {
    const tags = ['vocab', 'leech']
    const csv = ankiCardsToCsv([{ front: 'Q', back: 'A', tags: tags.join(' ') }])
    expect(csv).toBe('front,back,tags\nQ,A,vocab leech\n')
    const [parsed] = parseAnkiCsv(csv)
    expect(normalizedTags((parsed?.tags ?? '').split(/[\s,]+/u))).toEqual(tags)
  })
})

describe('ankiCardsWithFront', () => {
  it('keeps the rows with a front and counts the rows with only a back', () => {
    const cards = parseAnkiCsv('front,back,tags\nQ,A,\n,only a back,\n  ,also only a back,\nQ2,,\n')
    expect(ankiCardsWithFront(cards)).toEqual({
      cards: [{ front: 'Q', back: 'A', tags: '' }, { front: 'Q2', back: '', tags: '' }],
      skipped: 2,
    })
  })
})
