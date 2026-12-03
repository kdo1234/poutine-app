import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createLocalObjectMergeHints , markObjectDeletedHere } from '../services/localObjectMergeHints'
import type { WorkspacePanel } from './types'
import { registerPendingEditorCommit } from './pendingEditorCommits'
import { useWorkspacePanelAutosave, type WorkspacePanelAutosaveInput } from './useWorkspacePanelAutosave'
import { autosaveDraftKeyForWorkspacePanel } from './workspacePanelDraft'
import { at } from '../test/at';

const note = (id: string, panelId = `note:${id}`): WorkspacePanel => ({ id: panelId, vaultId: 'vault_test', type: 'note', noteId: id })
const transcript = (id: string): WorkspacePanel => ({ id: `transcript:${id}`, vaultId: 'vault_test', type: 'transcript', transcriptId: id })

function input(panels: WorkspacePanel[], overrides: Partial<WorkspacePanelAutosaveInput> = {}): WorkspacePanelAutosaveInput {
  return {
    workspacePanels: panels,
    workspacePanelsRef: { current: panels },
    stateForWorkspacePanel: () => ({ dirty: true, valid: true }),
    saveWorkspacePanelDraft: vi.fn(),
    saveWorkspacePanelDraftRef: { current: () => undefined },
    objectAutosaveTimersRef: { current: {} },
    // Each note was typed into: an untouched new note is never written (NF4, its own test).
    objectFieldDraftsRef: { current: Object.fromEntries(panels.flatMap((panel) => panel.type === 'note' ? [[panel.noteId, { body: 'Typed' }]] : [])) },
    localObjectMergeHintsRef: { current: createLocalObjectMergeHints() },
    isWorkspaceObjectPersisted: () => false,
    lookups: { panelPersonName: () => '', panelProjectName: () => '' },
    transcription: { recordingStartedTranscriptIds: new Set(), stopAllTranscriptionActivity: vi.fn(async () => undefined) },
    vaultWriteCoordinator: { flush: vi.fn(async () => undefined) },
    markObjectSaveAttempted: vi.fn(),
    ...overrides,
  }
}

describe('useWorkspacePanelAutosave', () => {
  it('a blank new person closes with no question, and the same panel with one typed character asks (A5, NF4)', () => {
    const blank: WorkspacePanel = { id: 'person:person_new', vaultId: 'vault_test', type: 'person', personId: 'person_new' }
    const lookups = { panelPersonName: () => '', panelProjectName: () => '' }
    const key = autosaveDraftKeyForWorkspacePanel(blank, lookups)
    const fields: Record<string, Record<string, unknown>> = {}
    const deps = input([blank], { stateForWorkspacePanel: () => ({ dirty: true, valid: false }), objectFieldDraftsRef: { current: fields } })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    expect(result.current.panelsThatLoseEditsOnClose([blank.id])).toEqual([])
    fields[key] = { firstName: 'Alex' }
    expect(result.current.panelsThatLoseEditsOnClose([blank.id]).map((panel) => panel.id)).toEqual([blank.id])
  })

  it('a quit flush reports a blank new person as nothing to lose and the same panel with a typed character as unsavable (A5, L1)', async () => {
    const blank: WorkspacePanel = { id: 'person:person_new', vaultId: 'vault_test', type: 'person', personId: 'person_new' }
    const key = autosaveDraftKeyForWorkspacePanel(blank, { panelPersonName: () => '', panelProjectName: () => '' })
    const fields: Record<string, Record<string, unknown>> = {}
    const deps = input([blank], { stateForWorkspacePanel: () => ({ dirty: true, valid: false }), objectFieldDraftsRef: { current: fields } })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    let report: Awaited<ReturnType<typeof result.current.flushUnsavedData>> | undefined
    await act(async () => { report = await result.current.flushUnsavedData('before-quit', { reportUnsavable: true }) })
    expect(report?.unsavablePanelIds).toEqual([])
    fields[key] = { firstName: 'Alex' }
    await act(async () => { report = await result.current.flushUnsavedData('before-quit', { reportUnsavable: true }) })
    expect(report?.unsavablePanelIds).toEqual([blank.id])
  })

  it('a close sees typing an editor has not committed yet in a new invalid panel (A5, L2)', () => {
    const fresh: WorkspacePanel = { id: 'task:task_new', vaultId: 'vault_test', type: 'task', taskId: 'task_new' }
    const fields: Record<string, Record<string, unknown>> = {}
    const deps = input([fresh], { stateForWorkspacePanel: () => ({ dirty: true, valid: false }), objectFieldDraftsRef: { current: fields } })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    expect(result.current.panelsThatLoseEditsOnClose([fresh.id])).toEqual([])
    // The editor still holds its text; the close check commits it first (its commit is a touch).
    const unregister = registerPendingEditorCommit('/vault', 'task_new', () => true)
    try {
      expect(result.current.panelsThatLoseEditsOnClose([fresh.id]).map((panel) => panel.id)).toEqual([fresh.id])
    } finally { unregister() }
  })

  it('a quit flush saves what can be saved and still reports the panels whose draft cannot be (A5)', async () => {
    const valid = note('note_ok')
    const unpicked = note('note_unpicked')
    const deps = input([valid, unpicked], { stateForWorkspacePanel: (panel) => ({ dirty: true, valid: panel.id !== unpicked.id }) })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    let report: Awaited<ReturnType<typeof result.current.flushUnsavedData>> | undefined
    await act(async () => { report = await result.current.flushUnsavedData('before-quit', { reportUnsavable: true }) })
    expect(report).toEqual({ unsavablePanelIds: [unpicked.id], failedWrites: 0 })
    expect(deps.saveWorkspacePanelDraft).toHaveBeenCalledWith(valid)
    expect(deps.saveWorkspacePanelDraft).not.toHaveBeenCalledWith(unpicked)
  })

  it('names the closing panels that would lose edits: an invalid field, or a transcript never saved (A5)', () => {
    const invalid = note('note_invalid')
    const fine = note('note_fine')
    const unsavedTranscript = transcript('transcript_unsaved')
    const savedTranscript = transcript('transcript_saved')
    const blankTranscript = transcript('transcript_blank')
    const lookups = { panelPersonName: () => '', panelProjectName: () => '' }
    const panels = [invalid, fine, unsavedTranscript, savedTranscript, blankTranscript]
    const base = input(panels)
    const deps = input(panels, {
      stateForWorkspacePanel: (panel) => ({ dirty: true, valid: panel.id !== invalid.id }),
      isWorkspaceObjectPersisted: (id) => id === 'transcript_saved' || id === 'note_fine' || id === 'note_invalid',
      // Only this transcript was named; the blank one is dirty by its defaults alone.
      objectFieldDraftsRef: { current: { ...base.objectFieldDraftsRef.current, [autosaveDraftKeyForWorkspacePanel(unsavedTranscript, lookups)]: { name: 'Standup' } } },
    })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    const ids = [invalid, fine, unsavedTranscript, savedTranscript, blankTranscript].map((panel) => panel.id)
    expect(result.current.panelsThatLoseEditsOnClose(ids).map((panel) => panel.id)).toEqual([invalid.id, unsavedTranscript.id])
    expect(result.current.panelsThatLoseEditsOnClose([fine.id])).toEqual([])
  })

  it('a vault-switch flush refuses, saving and stopping nothing, while a panel\'s draft cannot be saved (STORE-4)', async () => {
    const valid = note('note_ok')
    const unpicked = note('note_unpicked')
    const deps = input([valid, unpicked], {
      stateForWorkspacePanel: (panel) => ({ dirty: true, valid: panel.id !== unpicked.id }),
    })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))

    let report: Awaited<ReturnType<typeof result.current.flushUnsavedData>> | undefined
    await act(async () => { report = await result.current.flushUnsavedData('vault-switch', { refuseUnsavable: true }) })
    expect(report).toEqual({ unsavablePanelIds: [unpicked.id], failedWrites: 0 })
    expect(deps.saveWorkspacePanelDraft).not.toHaveBeenCalled()
    expect(deps.transcription.stopAllTranscriptionActivity).not.toHaveBeenCalled()
    expect(deps.vaultWriteCoordinator.flush).not.toHaveBeenCalled()
  })

  it('a flush reports the writes that failed while it ran (a panel save resolves once dispatched)', async () => {
    let failed = 2
    const flush = vi.fn(async () => { failed += 1 })
    const deps = input([note('note_one')], { vaultWriteCoordinator: { flush, failedWriteCount: () => failed } })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))

    let report: Awaited<ReturnType<typeof result.current.flushUnsavedData>> | undefined
    await act(async () => { report = await result.current.flushUnsavedData('vault-switch', { refuseUnsavable: true }) })
    expect(report).toEqual({ unsavablePanelIds: [], failedWrites: 1 })
  })

  it('flushes dirty panels and pending writes; only a closing reason stops transcription', async () => {
    const deps = input([note('note_one')])
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))

    await act(() => result.current.flushUnsavedData('reload-vault-from-disk'))
    expect(deps.transcription.stopAllTranscriptionActivity).not.toHaveBeenCalled()
    expect(deps.saveWorkspacePanelDraft).toHaveBeenCalledWith(deps.workspacePanels[0])
    expect(deps.vaultWriteCoordinator.flush).toHaveBeenCalled()

    await act(() => result.current.flushUnsavedData('reset-view-state'))
    expect(deps.transcription.stopAllTranscriptionActivity).toHaveBeenCalledWith('reset-view-state')
  })

  it.each([
    ['no draft', {}],
    ['an empty body', { note_new: { body: '' } }],
    ['a blank body and the references it opened with', { note_new: { body: ' \n', task: 'task_a1b2c3d4' } }],
  ])('writes no untouched new note on a flush, a close or the test bridge flush: %s (NF4)', async (_name, drafts) => {
    const deps = input([note('note_new')], { objectFieldDraftsRef: { current: drafts } })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    await act(() => result.current.flushUnsavedData('app-quit'))
    await act(() => result.current.forceSaveDirtyWorkspacePanelsForTests())
    expect(result.current.saveWorkspacePanelBeforeClose(note('note_new'))).toBeUndefined()
    expect(deps.saveWorkspacePanelDraft).not.toHaveBeenCalled()
  })

  it.each([
    ['a typed body', { body: 'Typed' }],
    ['a task linked after the note opened', { body: '', task: 'task_a1b2c3d4' }],
    ['fields set after the note opened', { body: '', people: ['person_a1b2c3d4'] }],
  ])('writes a touched new note on a flush and the test bridge flush: %s (NF4)', async (_name, touched) => {
    const saveRef = vi.fn()
    const draftsRef: { current: Record<string, Record<string, unknown>> } = { current: { note_new: { body: '' } } }
    const deps = input([note('note_new')], { objectFieldDraftsRef: draftsRef, saveWorkspacePanelDraftRef: { current: saveRef }, saveWorkspacePanelDraft: saveRef })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    await act(() => result.current.forceSaveDirtyWorkspacePanelsForTests())
    expect(saveRef).not.toHaveBeenCalled()
    draftsRef.current = { note_new: touched }
    await act(() => result.current.forceSaveDirtyWorkspacePanelsForTests())
    expect(saveRef).toHaveBeenCalledTimes(1)
    await act(() => result.current.flushUnsavedData('app-quit'))
    expect(saveRef).toHaveBeenCalledTimes(2)
  })

  it('the test bridge writes a new note whose typing the editor commits only when flushed, and an unsaved transcript (NF4)', async () => {
    const saveRef = vi.fn()
    const deps = input([note('note_new'), transcript('transcript_new')], {
      objectFieldDraftsRef: { current: {} }, saveWorkspacePanelDraftRef: { current: saveRef }, saveWorkspacePanelDraft: saveRef,
    })
    const unregister = registerPendingEditorCommit('/vault', 'note_new', () => true)
    try {
      const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
      await act(() => result.current.forceSaveDirtyWorkspacePanelsForTests())
    } finally { unregister() }
    expect(saveRef.mock.calls.map(([panel]) => (panel as WorkspacePanel).id)).toEqual(['note:note_new', 'transcript:transcript_new'])
  })

  it('flushes the write coordinator only after each async save is dispatched (quit, reload, LAN sync)', async () => {
    const events: string[] = []
    // An event-time save: it dispatches its write once the read-model client answers.
    const saveWorkspacePanelDraft = vi.fn(async (panel: WorkspacePanel) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      events.push(`write:${panel.id}`)
      return undefined
    })
    const saveRef = { current: saveWorkspacePanelDraft as (panel: WorkspacePanel) => unknown }
    const flush = vi.fn(async () => { events.push('flush') })
    const deps = input([note('note_one'), note('note_two')], {
      saveWorkspacePanelDraft, saveWorkspacePanelDraftRef: saveRef, vaultWriteCoordinator: { flush },
    })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))

    await act(() => result.current.flushUnsavedData('app-quit'))
    expect(events).toEqual(['write:note:note_one', 'write:note:note_two', 'flush'])

    events.length = 0
    await act(() => result.current.forceSaveDirtyWorkspacePanelsForTests())
    expect(events).toEqual(['write:note:note_one', 'write:note:note_two', 'flush'])
  })

  it('flushes a save before close that is still resolving when the app quits', async () => {
    const events: string[] = []
    let dispatchClose: () => void = () => undefined
    const saveWorkspacePanelDraft = vi.fn((panel: WorkspacePanel) => new Promise<undefined>((resolve) => {
      dispatchClose = () => {
        events.push(`write:${panel.id}`)
        resolve(undefined)
      }
    }))
    const flush = vi.fn(async () => { events.push('flush') })
    const deps = input([note('note_one')], {
      saveWorkspacePanelDraft,
      saveWorkspacePanelDraftRef: { current: saveWorkspacePanelDraft },
      vaultWriteCoordinator: { flush },
    })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))

    void result.current.saveWorkspacePanelBeforeClose(at(deps.workspacePanels, 0))
    deps.workspacePanels = []
    deps.workspacePanelsRef.current = []
    const quitting = result.current.flushUnsavedData('app-quit')
    await Promise.resolve()
    expect(flush).not.toHaveBeenCalled()
    dispatchClose()
    await act(() => quitting)
    // The close's save settles on a flush too (W6a), after the write like the quit's.
    expect(events).toEqual(['write:note:note_one', 'flush', 'flush'])
  })

  // W6a: the close holds its panel open until this settles, so it settles on the write, not the
  // dispatch. A save that wrote nothing (refused at dispatch, or a write failed) rejects, keeping
  // the panel and its draft, and the next close saves that same state again instead of closing on it.
  it.each([
    ['resolves once the write is done', { failures: 0, refused: false }, 'note:note_one', ['dispatch', 'flush']],
    ['rejects when a write failed meanwhile', { failures: 1, refused: false }, 'A save failed.', ['dispatch', 'flush']],
    ['rejects when it is refused at dispatch', { failures: 0, refused: true }, 'The save was refused.', ['dispatch']],
  ] as const)('a save before close that is still resolving %s', async (_label, { failures, refused }, outcome, expectedEvents) => {
    let failed = 0
    const events: string[] = []
    const saveWorkspacePanelDraft = vi.fn(async () => {
      events.push('dispatch')
      if (refused) throw new Error('The save was refused.')
      return 'note:note_one'
    })
    const flush = vi.fn(async () => { events.push('flush'); failed += failures })
    const deps = input([note('note_one')], {
      saveWorkspacePanelDraft,
      saveWorkspacePanelDraftRef: { current: saveWorkspacePanelDraft },
      vaultWriteCoordinator: { flush, failedWriteCount: () => failed },
    })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))

    const saved = Promise.resolve(result.current.saveWorkspacePanelBeforeClose(note('note_one')))
    if (outcome === 'note:note_one') {
      await expect(saved).resolves.toBe(outcome)
      return
    }
    await expect(saved).rejects.toThrow(outcome)
    expect(events).toEqual(expectedEvents)
    const again = Promise.resolve(result.current.saveWorkspacePanelBeforeClose(note('note_one')))
    expect(saveWorkspacePanelDraft).toHaveBeenCalledTimes(2)
    await expect(again).rejects.toThrow(outcome)
  })

  it('does not save an object deleted here, or an unsaved transcript that never recorded', async () => {
    const hints = createLocalObjectMergeHints()
    markObjectDeletedHere(hints, 'note_gone', 'vault_test')
    const deps = input([note('note_gone'), transcript('transcript_new')], { localObjectMergeHintsRef: { current: hints } })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))

    await act(() => result.current.flushUnsavedData('reload-vault-from-disk'))
    expect(deps.saveWorkspacePanelDraft).not.toHaveBeenCalled()
    expect(result.current.saveWorkspacePanelBeforeClose(at(deps.workspacePanels, 0))).toBeUndefined()
  })

  it('saves an unsaved transcript once recording started', async () => {
    const deps = input([transcript('transcript_live')], {
      transcription: { recordingStartedTranscriptIds: new Set(['transcript_live']), stopAllTranscriptionActivity: vi.fn(async () => undefined) },
    })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    await act(() => result.current.flushUnsavedData('reload-vault-from-disk'))
    expect(deps.saveWorkspacePanelDraft).toHaveBeenCalledTimes(1)
  })

  it('force-saves each dirty object once for the test bridge, then waits for the writes', async () => {
    const deps = input([note('note_one'), note('note_one', 'note:one:copy')])
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    await act(() => result.current.forceSaveDirtyWorkspacePanelsForTests())
    expect(deps.saveWorkspacePanelDraft).toHaveBeenCalledTimes(1)
    expect(deps.vaultWriteCoordinator.flush).toHaveBeenCalled()
  })

  it('never force-saves an object deleted here for the test bridge (APP-4)', async () => {
    const hints = createLocalObjectMergeHints()
    markObjectDeletedHere(hints, 'note_gone', 'vault_test')
    const deps = input([note('note_gone')], { localObjectMergeHintsRef: { current: hints } })
    const { result } = renderHook(() => useWorkspacePanelAutosave(deps))
    await act(() => result.current.forceSaveDirtyWorkspacePanelsForTests())
    expect(deps.saveWorkspacePanelDraft).not.toHaveBeenCalled()
  })

  it('gates a persisted generic-kind panel on real draft changes, like the core kinds (KIND-2)', async () => {
    const team = (id: string): WorkspacePanel => ({ id: `team:${id}`, vaultId: 'vault_test', type: 'team', teamId: id })
    const record = { id: 'team_1', name: 'Platform', description: '', members: [], leads: [], subteams: [], pinned: false, archived: false, createdAt: '', updatedAt: '' }
    const lookups = { panelPersonName: () => '', panelProjectName: () => '', loadedRecord: () => record as never }
    const unchanged = input([team('team_1')], { isWorkspaceObjectPersisted: () => true, objectFieldDraftsRef: { current: { team_1: { name: 'Platform' } } }, lookups })
    const first = renderHook(() => useWorkspacePanelAutosave(unchanged))
    await act(() => first.result.current.flushUnsavedData('reload-vault-from-disk'))
    expect(unchanged.saveWorkspacePanelDraft).not.toHaveBeenCalled()

    const changed = input([team('team_1')], { isWorkspaceObjectPersisted: () => true, objectFieldDraftsRef: { current: { team_1: { name: 'Platform 2' } } }, lookups })
    const second = renderHook(() => useWorkspacePanelAutosave(changed))
    await act(() => second.result.current.flushUnsavedData('reload-vault-from-disk'))
    expect(changed.saveWorkspacePanelDraft).toHaveBeenCalledTimes(1)
  })
})
