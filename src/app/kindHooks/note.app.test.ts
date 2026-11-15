import { describe, expect, it, vi } from 'vitest'
import { noteAppHooks } from './note.app'
import type { NoteHookContext } from './note.app'

const factory = vi.hoisted(() => ({ merge: vi.fn(async (_ids: string[]) => {}), clone: vi.fn(), create: vi.fn() }))
vi.mock('../orchestrators/noteOrchestrators', () => ({
  makeNoteOrchestrators: () => ({ ...Object.fromEntries(['noteCreateFromChatMessage'].map((n) => [n, n])), noteMergeNotes: factory.merge, noteDraftClone: factory.clone, noteCreateFromButton: factory.create }),
}))

const ctx = {} as NoteHookContext

describe('note app hooks', () => {
  it("mergeObjects calls the kind's merge with a copy of the ids", async () => {
    const ids = ['a', 'b']
    await noteAppHooks.mergeObjects(ids, ctx)
    expect(factory.merge).toHaveBeenCalledWith(['a', 'b'])
    expect(factory.merge.mock.calls[0]?.[0]).not.toBe(ids)
  })

  it("cloneDraft calls the kind's clone with the record", () => {
    const record = { id: 'x' } as Parameters<typeof noteAppHooks.cloneDraft>[0]
    noteAppHooks.cloneDraft(record, ctx)
    expect(factory.clone).toHaveBeenCalledWith(record)
  })
})
describe('note createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    noteAppHooks.createObject(options, ctx)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
})

describe('note extras', () => {
  it('extras holds exactly the listed names', () => {
    const extras = noteAppHooks.extras({} as NoteHookContext)
    expect(Object.keys(extras).sort()).toEqual(['noteCreateFromChatMessage'].sort())
    expect(extras).toEqual(Object.fromEntries(['noteCreateFromChatMessage'].map((n) => [n, n])))
  })
})
