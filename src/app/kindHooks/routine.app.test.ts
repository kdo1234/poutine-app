// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { routineAppHooks, type RoutineHookContext } from './routine.app'
import { routineSaveHooks } from './routine.save'

const factory = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('../orchestrators/routineOrchestrators', () => ({
  makeRoutineOrchestrators: () => ({ routineCreateFromButton: factory.create }),
}))

describe('routine app hooks', () => {
  it('exposes the save hooks', () => expect(routineAppHooks.prepareSave).toBe(routineSaveHooks.prepareSave))
})

describe('routine createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    routineAppHooks.createObject(options, {} as RoutineHookContext)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
})
