// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { cardAppHooks, type CardHookContext } from './card.app'
import { cardSaveHooks } from './card.save'

const factory = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('../orchestrators/cardOrchestrators', () => ({
  makeCardOrchestrators: () => ({ ...Object.fromEntries(['cardCreateFromCapture', 'cardApplyReview'].map((n) => [n, n])), cardCreateFromButton: factory.create }),
}))

describe('card app hooks', () => {
  it('exposes the save hooks', () => expect(cardAppHooks.prepareSave).toBe(cardSaveHooks.prepareSave))
})

describe('card createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    cardAppHooks.createObject(options, {} as CardHookContext)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
})

describe('card extras', () => {
  it('extras holds exactly the listed names', () => {
    const extras = cardAppHooks.extras({} as CardHookContext)
    expect(Object.keys(extras).sort()).toEqual(['cardCreateFromCapture', 'cardApplyReview'].sort())
    expect(extras).toEqual(Object.fromEntries(['cardCreateFromCapture', 'cardApplyReview'].map((n) => [n, n])))
  })
})
