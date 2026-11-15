// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { paperAppHooks, type PaperHookContext } from './paper.app'
import { paperSaveHooks } from './paper.save'

const factory = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('../orchestrators/paperOrchestrators', () => ({
  makePaperOrchestrators: () => ({ paperCreateFromButton: factory.create }),
}))

describe('paper app hooks', () => {
  it('exposes the save hooks', () => expect(paperAppHooks.isValid).toBe(paperSaveHooks.isValid))
})

describe('paper createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    paperAppHooks.createObject(options, {} as PaperHookContext)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
})
