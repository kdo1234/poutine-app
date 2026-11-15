// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { transcriptAppHooks, type TranscriptHookContext } from './transcript.app'
import { transcriptSaveHooks } from './transcript.save'

const factory = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('../orchestrators/transcriptOrchestrators', () => ({
  makeTranscriptOrchestrators: () => ({ transcriptCreateFromButton: factory.create }),
}))

describe('transcript app hooks', () => {
  it('exposes the save hooks', () => expect(transcriptAppHooks.isValid).toBe(transcriptSaveHooks.isValid))
})

describe('transcript createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    transcriptAppHooks.createObject(options, {} as TranscriptHookContext)
    expect(factory.create).toHaveBeenCalledWith(options)
  })
})
