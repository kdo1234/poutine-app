// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { captureDroppedFiles, sourceAppHooks, type SourceHookContext } from './source.app'
import { sourceSaveHooks } from './source.save'

const factory = vi.hoisted(() => ({ create: vi.fn(), capture: vi.fn(), importFile: vi.fn(), fromFile: vi.fn() }))
vi.mock('../orchestrators/sourceOrchestrators', () => ({
  makeSourceOrchestrators: () => ({
    sourceCreateFromButton: factory.create,
    sourceCaptureFromFiles: factory.capture,
    sourceImportFile: factory.importFile,
    sourceCreateFromFile: factory.fromFile,
  }),
}))

describe('source app hooks', () => {
  it('exposes the save hooks', () => expect(sourceAppHooks.prepareSave).toBe(sourceSaveHooks.prepareSave))
})

describe('source createObject', () => {
  it("createObject calls the kind's creator with the options", () => {
    const options = { display: 'x' }
    sourceAppHooks.createObject(options, {} as SourceHookContext)
    expect(factory.create).toHaveBeenCalledWith(options)
  })

  it('exposes capture and import on the kind actions', () => {
    const extras = sourceAppHooks.extras({} as SourceHookContext)
    expect(extras.sourceCaptureFromFiles).toBe(factory.capture)
    expect(extras.sourceImportFile).toBe(factory.importFile)
    expect(extras.sourceCreateFromFile).toBe(factory.fromFile)
  })

  it('sends a Sources drop through the capture extra', () => {
    const file = new File(['%PDF'], 'Paper.pdf')
    void captureDroppedFiles({ sourceCaptureFromFiles: factory.capture }, [file], 'https://example.com/a')
    expect(factory.capture).toHaveBeenCalledWith([file], { url: 'https://example.com/a' })
    factory.capture.mockClear()
    void captureDroppedFiles({ sourceCaptureFromFiles: factory.capture }, [file], '')
    expect(factory.capture).toHaveBeenCalledWith([file], {})
  })
})
