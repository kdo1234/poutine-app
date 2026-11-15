import { defaultSaveOf } from '../../test/kindSaveHarness'
import { recordWithDefaults } from '../../domain/newRecord'
// @vitest-environment node
import { forgetOpenedDraft, openedDraftRecord } from '../openedDrafts'
import { testReadModelReader } from '../../test/readModelTestClient'
import { describe, expect, it, vi } from 'vitest'
import { makeSourceOrchestrators } from './sourceOrchestrators'
import * as deviceClassModule from '../deviceClass'
import { registerSourceAddHandler } from '../cameraSourceRequest'
import * as platform from '../../platform/platformApi'
import { fakeVaultWriteCoordinator } from '../../test/appTestUtils'
import { registerVaultWriteCoordinator } from '../../services/vaultWriteCoordinatorRegistry'
import type { SourceRecord } from '../../domain/types'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import type { SourceOrchestratorContext } from './sourceOrchestrators'
import { failedReport } from '../../test/recordFixtures'
import { shownAppError } from '../../test/shownAppError'
import { at } from '../../test/at';

function sourceContext(overrides: Partial<SourceOrchestratorContext> = {}): SourceOrchestratorContext {
  return {
    workspaceReady: true,
    sourceRecords: [],
    vaultPath: '/vault',
    readModel: testReadModelReader(null),
    saveManyObjectMutations: vi.fn(async () => okObjectMutationReport()),
    draftField: (_key, _field, fallback) => fallback,
    patchDrafts: vi.fn(),
    saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
    showAppError: vi.fn(),
    editorStatesFor: () => ({ editorStates: { source: vi.fn(() => ({ dirty: false, valid: true })) } }),
    openSourcePanel: vi.fn(),
    ...overrides,
  }
}

describe('makeSourceOrchestrators', () => {
  it('opens a new source as a draft: nothing is written and its panel opens', () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const openSourcePanel = vi.fn()

    makeSourceOrchestrators(sourceContext({ saveObjectMutation, openSourcePanel })).sourceCreateFromButton({ mode: 'same-group' })

    expect(saveObjectMutation).not.toHaveBeenCalled()
    const id = String(at(openSourcePanel.mock.calls, 0)[0])
    const source = openedDraftRecord('source', id)
    expect(source).toMatchObject({ name: '', mediaType: 'web', uri: '', pinned: false, archived: false })
    expect(id).toMatch(/^source_[a-z0-9]{8}$/)
    expect(openSourcePanel).toHaveBeenCalledWith(id, 'same-group')
    forgetOpenedDraft(id)
  })

  it('restores the previous source when a draft save fails', async () => {
    const previous: SourceRecord = recordWithDefaults('source', {
      id: 'source_one',
      name: 'Original',
      mediaType: 'web',
      uri: 'https://example.com/original',
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      pinned: false,
      archived: false,
    })
    const saveObjectMutation = vi.fn(async () => failedReport('source update failed', { objectId: previous.id, path: 'source/source_one.toml' }, { kind: 'source', objectId: 'source_failed' }))
    const showAppError = vi.fn()

    await expect(Promise.resolve(defaultSaveOf('source', sourceContext({
      sourceRecords: [previous],
      draftField: vi.fn((_key, field, fallback) => field === 'name' ? 'Edited' : fallback),
      patchDrafts: vi.fn(),
      saveObjectMutation,
      showAppError,
      editorStatesFor: () => ({ editorStates: { source: vi.fn(() => ({ dirty: true, valid: true })) } }),
    }))(previous))).resolves.toBe(true)

    await flushSourceCreate()

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'source',
      object: expect.objectContaining({ id: previous.id, name: 'Edited' }),
      previous,
      source: 'orchestrator',
      errorPath: 'source/source_one.toml',
    }))
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'source/source_one.toml', message: 'source update failed' }), { supersedes: 'save' })
  })

  it('opens the file picker and saves the chosen file as a source', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4\n')
    const pickSourceFile = vi.fn(async () => ({ path: '/tmp/Paper.pdf', fileName: 'Paper.pdf', byteSize: pdf.byteLength }))
    const readBinaryFile = vi.fn(async () => pdf)
    const spy = vi.spyOn(platform, 'platformApi').mockReturnValue({ pickSourceFile, readBinaryFile } as never)
    const coordinator = fakeVaultWriteCoordinator()
    registerVaultWriteCoordinator('/vault', coordinator)
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const openSourcePanel = vi.fn()
    try {
      makeSourceOrchestrators(sourceContext({ saveManyObjectMutations, openSourcePanel })).sourceCreateFromButton({ mode: 'same-group' })
      await vi.waitFor(() => expect(openSourcePanel).toHaveBeenCalled())
      expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
        source: 'orchestrator',
        mutations: [expect.objectContaining({ object: expect.objectContaining({ mediaType: 'pdf', name: 'Paper.pdf' }) })],
      }))
      expect(coordinator.writeVaultFile).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it.each([['iphone', true], ['ipad', true], ['mac', false]] as const)('the Sources + on %s opens the add sheet: %s', async (deviceClass, sheet) => {
    const pickSourceFile = vi.fn(async () => null)
    const spy = vi.spyOn(platform, 'platformApi').mockReturnValue({ pickSourceFile, readBinaryFile: vi.fn() } as never)
    const device = vi.spyOn(deviceClassModule, 'getDeviceClass').mockReturnValue(deviceClass)
    const handler = vi.fn()
    const off = registerSourceAddHandler(handler)
    try {
      makeSourceOrchestrators(sourceContext()).sourceCreateFromButton({ mode: 'same-group' })
      expect(handler).toHaveBeenCalledTimes(sheet ? 1 : 0)
      expect(pickSourceFile).toHaveBeenCalledTimes(sheet ? 0 : 1)
      if (sheet) {
        handler.mock.calls[0]?.[0]()
        expect(pickSourceFile).toHaveBeenCalledTimes(1)
      }
    } finally {
      off()
      device.mockRestore()
      spy.mockRestore()
    }
  })

  it('saves a file dropped on Sources through the intake reader', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4\n')
    const file = new File([pdf], 'Dropped.pdf', { type: 'application/pdf' })
    const coordinator = fakeVaultWriteCoordinator()
    registerVaultWriteCoordinator('/vault', coordinator)
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const openSourcePanel = vi.fn()
    await makeSourceOrchestrators(sourceContext({ saveManyObjectMutations, openSourcePanel })).sourceCaptureFromFiles([file])
    expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
      source: 'drag-drop',
      mutations: [expect.objectContaining({ object: expect.objectContaining({ mediaType: 'pdf', name: 'Dropped.pdf' }) })],
    }))
    expect(openSourcePanel).not.toHaveBeenCalled()
    expect(coordinator.writeVaultFile).toHaveBeenCalled()
  })

  it('keeps a file dropped on a note as a fresh source linked to its task and project, even for the same bytes', async () => {
    const file = () => new File([new TextEncoder().encode('%PDF-1.4\n')], 'Dropped.pdf', { type: 'application/pdf' })
    registerVaultWriteCoordinator('/vault', fakeVaultWriteCoordinator())
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeSourceOrchestrators(sourceContext({ saveManyObjectMutations }))
    const links = { taskId: 'task_one', projectId: 'project_one' }
    const first = await orchestrators.sourceCreateFromFile(file(), links)
    const second = await orchestrators.sourceCreateFromFile(file(), links)
    expect(first).toEqual({ id: expect.stringMatching(/^source_[a-z0-9]{8}$/), title: 'Dropped.pdf' })
    expect(second?.id).not.toBe(first?.id)
    expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
      source: 'drag-drop',
      mutations: [expect.objectContaining({ object: expect.objectContaining({ id: first?.id, taskId: 'task_one', projectId: 'project_one' }) })],
    }))
  })

  it('does not create or open sources before the workspace is ready', () => {
    const saveObjectMutation = vi.fn()
    const openSourcePanel = vi.fn()

    makeSourceOrchestrators(sourceContext({
      workspaceReady: false,
      saveObjectMutation,
      openSourcePanel,
    })).sourceCreateFromButton({ mode: 'same-group' })

    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(openSourcePanel).not.toHaveBeenCalled()
  })
})

async function flushSourceCreate() {
  await Promise.resolve()
  await Promise.resolve()
}


