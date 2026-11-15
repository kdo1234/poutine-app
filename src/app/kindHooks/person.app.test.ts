import { describe, expect, it, vi } from 'vitest'
import { personAppHooks } from './person.app'
import type { PersonHookContext } from './person.app'

const factory = vi.hoisted(() => ({ merge: vi.fn(async (_ids: string[]) => {}), clone: vi.fn(), create: vi.fn() }))
vi.mock('../orchestrators/personOrchestrators', () => ({
  makePersonOrchestrators: () => ({ personMergePeople: factory.merge, unusedClone: factory.clone, personCreateFromButton: factory.create }),
}))

const ctx = {} as PersonHookContext

describe('person app hooks', () => {
  it("mergeObjects calls the kind's merge with a copy of the ids", async () => {
    const ids = ['a', 'b']
    await personAppHooks.mergeObjects(ids, ctx)
    expect(factory.merge).toHaveBeenCalledWith(['a', 'b'])
    expect(factory.merge.mock.calls[0]?.[0]).not.toBe(ids)
  })
})
describe('person createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    personAppHooks.createObject(options, ctx)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
})
