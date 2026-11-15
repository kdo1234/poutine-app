import { describe, expect, it } from 'vitest'
import { spokenQuickAddPhrases, withoutSpokenPhrases } from './spokenQuickAdd'

describe('spoken quick add', () => {
  it('rewrites tag and due phrases and finds person and project phrases', () => {
    const { text, phrases } = spokenQuickAddPhrases('Order seeds for Maria Lopez in the Community Garden project due Friday tag spring')
    expect(text).toBe('Order seeds for Maria Lopez in the Community Garden project Friday #spring')
    expect(phrases.map(({ trigger, name }) => [trigger, name])).toEqual([['@', 'Maria Lopez'], ['^', 'Community Garden']])
  })

  it('reads "assign to" and "project <Name>", and needs a capital for a name', () => {
    expect(spokenQuickAddPhrases('Call the bank assign to Ava project Garden').phrases.map(({ trigger, name }) => [trigger, name])).toEqual([['@', 'Ava'], ['^', 'Garden']])
    expect(spokenQuickAddPhrases('Wait for the delivery').phrases).toEqual([])
  })

  it('cuts only the resolved phrases', () => {
    const { text, phrases } = spokenQuickAddPhrases('Call for Ava in the Garden project')
    expect(withoutSpokenPhrases(text, phrases.filter((phrase) => phrase.trigger === '@'))).toBe('Call in the Garden project')
  })
})
