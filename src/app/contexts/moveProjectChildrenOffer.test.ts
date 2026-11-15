import { describe, expect, it } from 'vitest'
import { moveProjectChildrenOffer } from './moveProjectChildrenOffer'

describe('moveProjectChildrenOffer', () => {
  it('names the project and offers to move its children up', () => {
    const offer = moveProjectChildrenOffer('Alpha')
    expect(offer.title).toBe('Can\'t delete "Alpha"')
    expect(offer.choices).toEqual(['Move children up'])
    expect(offer.choices[offer.defaultChoice]).toBe('Move children up')
    expect(offer.cancelTitle).toBe('Cancel')
  })
})
