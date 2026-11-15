// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { projectAppHooks, type ProjectHookContext } from './project.app'
import { projectSaveHooks } from './project.save'

const factory = vi.hoisted(() => ({ create: vi.fn(), remove: vi.fn() }))
vi.mock('../orchestrators/projectOrchestrators', () => ({
  makeProjectOrchestrators: () => ({ projectCreateFromButton: factory.create, projectRemove: factory.remove }),
}))

describe('project app hooks', () => {
  it('exposes the save hooks', () => expect(projectAppHooks.isValid).toBe(projectSaveHooks.isValid))
})

describe('project createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    projectAppHooks.createObject(options, {} as ProjectHookContext)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
  it("removeObject calls the kind's remove with the id and options", () => {
    const options = { confirm: true }
    projectAppHooks.removeObject('p1', options, {} as ProjectHookContext)
    expect(factory.remove).toHaveBeenCalledWith('p1', options)
  })
})
