import { describe, expect, it } from 'vitest'
import { noteDisplayTitle } from './references'
import { deleteUnknownMessage, singleDeleteLabel } from './deleteWording'

describe('the one delete wording', () => {
  it('labels an object by its kind name and quoted title', () => {
    expect(singleDeleteLabel('person', 'Avery')).toBe('person "Avery"')
  })

  it('says the same thing whenever the vault cannot answer', () => {
    expect(deleteUnknownMessage).toBe('Unable to delete: try again once the vault finishes indexing.')
  })

  it('a note titled by a heading is labelled without the heading marker', () => {
    expect(singleDeleteLabel('note', noteDisplayTitle('# Garden ideas\nbody'))).toBe('note "Garden ideas"')
  })
})
