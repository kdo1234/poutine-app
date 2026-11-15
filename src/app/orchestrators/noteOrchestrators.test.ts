import { recordWithDefaults } from '../../domain/newRecord'
import { waitFor } from '@testing-library/react'
import { createPendingTargetStore } from '../pendingReferenceTargets'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { testReadModelReader } from '../../test/readModelTestClient'
import { testVaultReadModelOf } from '../../test/readModelTestUtils'
import { projectRecordFixture, taskRecordFixture, failedReport } from '../../test/recordFixtures'
import { createNote } from '../../domain/markdown'
import type { NoteRecord, PaperRecord } from '../../domain/types'
import { createTestVault } from '../../test/testVaultFactory'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import type { NoteOrchestratorContext } from './noteOrchestrators'
import { makeNoteOrchestrators } from './noteOrchestrators'
import { AssetManager } from '../../components/markdownAssetManager'
import { heldMergeSteps, indexedReferrerLoader } from '../../test/orchestratorMergeFixtures'
import type { SaveManyRequest, SaveObjectRequest } from '../objectMutationCoordinator'
import { shownAppError } from '../../test/shownAppError'
import { at } from '../../test/at';

const platformApiMock = vi.hoisted(() => vi.fn())

vi.mock('../../platform/platformApi', () => ({
  platformApi: platformApiMock,
}))

function context(overrides: Partial<NoteOrchestratorContext> = {}): NoteOrchestratorContext {
  const note = createNote('Original note', 'Original note body')
  return {
    sessionVaultId: 'vault_test',
    workspaceReady: true,
    vaultPath: '/vault',
    noteRecords: [note],
    readModel: testReadModelReader(null),
    loadObjectReferrers: async () => [],
    // The notes' files hold the loaded records.
    loadObject: async (_kind, id) => (overrides.noteRecords ?? [note]).find((record) => record.id === id) ?? null,
    selectedObjectIds: {},
    patchDrafts: vi.fn(),
    draftField: vi.fn((_key, _field, fallback) => fallback),
    clearDraft: vi.fn(),
    setSelectedObjectId: vi.fn(),
    clearSelectedObjectId: vi.fn(),
    openObjectPanel: vi.fn(),
    openNotePanel: vi.fn(),
    saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
    saveManyObjectMutations: vi.fn(async () => okObjectMutationReport()),
    runDeleteSet: vi.fn(async () => true),
    showAppError: vi.fn(),
    confirmMerge: vi.fn(async () => 'kept'),
    chatCreationContext: vi.fn(() => ({})),
    editorStatesFor: () => ({ editorStates: { note: vi.fn(() => ({ dirty: true, valid: true })) } }),
    nextNoteSequenceForTask: vi.fn(() => 0),
    noteFromChatMessageClip: vi.fn(),
    pendingSingleReferenceTargets: createPendingTargetStore<PendingSingleReferenceTarget>(),
    ...overrides,
  }
}

/** Clones `note` over a map of binary files (a missing one rejects with ENOENT) plus any
 *  other platform calls, and returns the clone's id and body as its panel opened them. */
async function cloneOverFiles(note: NoteRecord, files: Map<string, Uint8Array>, api: Record<string, unknown> = {}) {
  const readBinaryFile = vi.fn(async (path: string) => {
    const bytes = files.get(path)
    if (bytes) return bytes
    throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
  })
  const writeBinaryFile = vi.fn(async (path: string, bytes: Uint8Array) => {
    files.set(path, bytes)
    return { ok: true as const }
  })
  platformApiMock.mockReturnValue({ readBinaryFile, writeBinaryFile, ...api })
  const openObjectPanel = vi.fn()
  const patchDrafts = vi.fn()
  await makeNoteOrchestrators(context({ noteRecords: [note], openObjectPanel, patchDrafts })).noteDraftClone(note)
  const cloneId = (openObjectPanel.mock.calls[0] as unknown as [{ noteId: string }])[0].noteId
  const cloneBody = (patchDrafts.mock.calls[0] as unknown as [string, { body: string }])[1].body
  return { cloneId, cloneBody, writeBinaryFile, openObjectPanel }
}

/** Merges two notes with nothing open or dirty; returns the batch and error spies. */
async function mergeTwoNotes(noteA: NoteRecord, noteB: NoteRecord, overrides: Partial<NoteOrchestratorContext>) {
  const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
  const showAppError = vi.fn()
  const runDeleteSet = vi.fn(async () => true)
  await makeNoteOrchestrators(context({
    noteRecords: [noteA, noteB],
    saveManyObjectMutations,
    runDeleteSet,
    showAppError,
    editorStatesFor: () => ({ editorStates: { note: vi.fn(() => ({ dirty: false, valid: true })) } }),
    ...overrides,
  })).noteMergeNotes([noteA.id, noteB.id])
  return { saveManyObjectMutations, showAppError, runDeleteSet: overrides.runDeleteSet ?? runDeleteSet }
}

describe('note orchestrators', () => {
  beforeEach(() => {
    platformApiMock.mockReset()
    platformApiMock.mockReturnValue(null)
  })

  it('display becomes the note body', () => {
    const patchDrafts = vi.fn()
    const openObjectPanel = vi.fn()
    makeNoteOrchestrators(context({ patchDrafts, openObjectPanel })).noteCreateFromButton({ display: 'Call Ann', mode: 'new-group' })
    expect(patchDrafts).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ body: 'Call Ann' }))
    expect(openObjectPanel).toHaveBeenCalledWith(expect.objectContaining({ type: 'note' }), 'new-group')
  })

  it('clones a note with its tags', async () => {
    const note = { ...createNote('Tagged'), id: 'note_tagged', tags: ['home'] }
    const patchDrafts = vi.fn()
    await makeNoteOrchestrators(context({ noteRecords: [note], patchDrafts })).noteDraftClone(note)
    const fields = (patchDrafts.mock.calls[0] as unknown as [string, { tags?: string[] }])[1]
    expect(fields.tags).toEqual(['home'])
  })

  it('a clone keeps tags and unpicked reference text, not its source fields', async () => {
    const note = { ...createNote('Sourced'), id: 'note_sourced', tags: ['home'], sourceId: 'source_a', sourceQuoteText: 'quote', sourcePaperId: 'paper_a' } as NoteRecord
    const patchDrafts = vi.fn()
    const draftField = (_id: string, field: string, fallback: unknown) => (field === 'taskId' ? 'Not yet picked' : fallback)
    await makeNoteOrchestrators(context({ noteRecords: [note], patchDrafts, draftField })).noteDraftClone(note)
    const fields = (patchDrafts.mock.calls[0] as unknown as [string, Record<string, unknown>])[1]
    expect(fields).toMatchObject({ tags: ['home'], taskId: 'Not yet picked' })
    expect(Object.keys(fields)).not.toContain('sourceId')
    expect(Object.keys(fields)).not.toContain('sourceQuoteText')
    expect(Object.keys(fields)).not.toContain('sourcePaperId')
  })

  it('keeps a task and project that are not loaded when the note is saved', async () => {
    const crowd = Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}` }))
    const readModel = testReadModelReader(await testVaultReadModelOf([...crowd, taskRecordFixture({ id: 'task_unloaded', name: 'Unloaded task' })]))
    const note: NoteRecord = { ...createNote('Note', 'Body'), id: 'note_kept', taskId: 'task_unloaded', projectId: 'project_p299' }
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())

    await makeNoteOrchestrators(context({ noteRecords: [note], readModel, saveObjectMutation, saveManyObjectMutations })).noteSave(note)

    const calls = [...saveObjectMutation.mock.calls, ...saveManyObjectMutations.mock.calls] as unknown as Array<[unknown]>
    expect(JSON.stringify(calls)).toContain('"projectId":"project_p299"')
    expect(JSON.stringify(calls)).toContain('"taskId":"task_unloaded"')
  })

  it('populates the field whose Add note opened this note\'s panel, and no other (APP-2)', async () => {
    const note: NoteRecord = { ...createNote('Linked note', 'Linked note body'), id: 'note_linked' }
    const patchDrafts = vi.fn()
    const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
    pendingSingleReferenceTargets.set('note:note_linked', { objectKey: 'task:task_1', recordId: 'task_1', fieldKey: 'sourceNoteId', draftFieldName: 'sourceNote', refKind: 'note' })
    pendingSingleReferenceTargets.set('note:note_other', { objectKey: 'task:task_2', recordId: 'task_2', fieldKey: 'sourceNoteId', draftFieldName: 'sourceNote', refKind: 'note' })
    const ctx = context({ noteRecords: [note], patchDrafts, pendingSingleReferenceTargets })

    expect(await makeNoteOrchestrators(ctx).noteSave(note)).toBe(true)
    await Promise.resolve()

    expect(patchDrafts).toHaveBeenCalledTimes(1)
    expect(patchDrafts).toHaveBeenCalledWith('task_1', { sourceNote: 'note_linked' })
    expect(pendingSingleReferenceTargets.get('note:note_linked')).toBeNull()
    expect(pendingSingleReferenceTargets.get('note:note_other')).not.toBeNull()
  })

  it('restores the previous note when a draft save fails', async () => {
    const note: NoteRecord = { ...createNote('Linked note', 'Linked note body'), id: 'note_linked' }
    const showAppError = vi.fn()
    const saveObjectMutation = vi.fn(async () => failedReport('note save failed', {}, { kind: 'note', objectId: 'note_linked' }))
    const ctx = context({
      noteRecords: [note],
      showAppError,
      saveObjectMutation,
      draftField: vi.fn((_key, field, fallback) => field === 'body' ? 'Edited body' : fallback),
    })

    expect(await makeNoteOrchestrators(ctx).noteSave(note)).toBe(true)
    await Promise.resolve()
    await Promise.resolve()

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'note',
      object: expect.objectContaining({ id: note.id, body: 'Edited body' }),
      previous: note,
      source: 'orchestrator',
      errorPath: 'note/note_linked.md',
    }))
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'note/note_linked.md', message: 'note save failed' }), { supersedes: 'save' })
  })

  it('shows a note save the disk refused as the clear permission copy, not the raw errno (m105)', async () => {
    const note: NoteRecord = { ...createNote('Read-only note', 'Body'), id: 'note_readonly' }
    const showAppError = vi.fn()
    const saveObjectMutation = vi.fn(async () => failedReport("EACCES: permission denied, access '/v/note/note_readonly.md'", { code: 'EACCES' }, { kind: 'note', objectId: 'note_readonly' }))
    const ctx = context({ noteRecords: [note], showAppError, saveObjectMutation, draftField: vi.fn((_key, field, fallback) => field === 'body' ? 'Edited body' : fallback) })

    await makeNoteOrchestrators(ctx).noteSave(note)
    await waitFor(() => expect(showAppError).toHaveBeenCalled())

    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'note/note_readonly.md', message: expect.stringMatching(/^Poutine is not allowed to write this file.*\(EACCES\)$/su) }), { supersedes: 'save' })
  })

  it('persists draft markdown body changes to the note file', async () => {
    const vault = createTestVault()
    try {
      const note: NoteRecord = { ...createNote('Linked note', 'Original markdown body'), id: 'note_12345678' }
      const editedMarkdown = ['Edited **markdown** body', '', '- persisted item'].join('\n')
      let savedPath = ''
      const saveObjectMutation = vi.fn(async (request: SaveObjectRequest) => {
        savedPath = vault.writeObject(request.kind, request.object)
        return okObjectMutationReport()
      })
      const ctx = context({
        vaultPath: vault.root,
        noteRecords: [note],
        draftField: vi.fn((_key, field, fallback) => field === 'body' ? editedMarkdown : fallback),
        saveObjectMutation,
      })

      expect(await makeNoteOrchestrators(ctx).noteSave(note)).toBe(true)

      await waitFor(() => expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'note',
        object: expect.objectContaining({ id: note.id, body: editedMarkdown }),
        previous: note,
        source: 'orchestrator',
        errorPath: 'note/note_12345678.md',
      })))
      await saveObjectMutation.mock.results[0]?.value
      expect(savedPath).toBeTruthy()
      expect(vault.readFile(savedPath)).toContain(editedMarkdown)
    } finally {
      vault.cleanup()
    }
  })

  it('a note merge holds quit from the answer on: the batch, then the delete of the merged-away note', async () => {
    const noteA = { ...createNote('Alpha', 'Alpha'), id: 'note_a' }
    const noteB = { ...createNote('Beta', 'Beta'), id: 'note_b' }
    const held = heldMergeSteps()
    const ctx = context({
      noteRecords: [noteA, noteB],
      confirmMerge: held.confirm,
      runDeleteSet: held.runDeleteSet,
      editorStatesFor: () => ({ editorStates: { note: vi.fn(() => ({ dirty: false, valid: true })) } }),
    })
    await held.proveQuitHeld(makeNoteOrchestrators(ctx).noteMergeNotes([noteA.id, noteB.id]), noteA.id)
  })

  it('keeps the note the merge dialog picks, and writes nothing when it is cancelled (NF7)', async () => {
    const noteA = { ...createNote('Alpha', 'Alpha'), id: 'note_a' }
    const noteB = { ...createNote('Beta', 'Beta'), id: 'note_b' }
    const cancelled = await mergeTwoNotes(noteA, noteB, { confirmMerge: vi.fn(async () => null) })
    expect(cancelled.saveManyObjectMutations).not.toHaveBeenCalled()

    const confirmMerge = vi.fn(async () => noteB.id)
    const { saveManyObjectMutations, runDeleteSet } = await mergeTwoNotes(noteA, noteB, { confirmMerge })
    expect(confirmMerge).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'note_a' }), expect.objectContaining({ id: 'note_b' })]),
      expect.any(Function),
      'note_a',
    )
    const countsFor = (confirmMerge.mock.calls as unknown as Array<[unknown, (id: string) => unknown]>)[0]![1]
    expect(countsFor('note_b')).toEqual({ refsCount: 0, assetCount: 0 })
    const request = at((saveManyObjectMutations.mock.calls as unknown as Array<[SaveManyRequest]>), 0)[0]
    expect(runDeleteSet).toHaveBeenCalledWith('Merged notes', [expect.objectContaining({ kind: 'note', id: 'note_a' })])
    expect(request.mutations).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'save', kind: 'note', object: expect.objectContaining({ id: 'note_b' }) })]))
  })

  it('a failed merge save deletes nothing and keeps the merged-away note\'s UI', async () => {
    const noteA: NoteRecord = { ...createNote('Alpha', 'Alpha body'), id: 'note_a' }
    const noteB: NoteRecord = { ...createNote('Beta', 'Beta body'), id: 'note_b' }
    const previousPage = paperLinkedToNote(noteB.id)
    const saveManyObjectMutations = vi.fn(async () => failedReport('save failed', {
      kind: 'note',
      objectId: noteA.id,
      operation: 'save',
      path: 'note/note_a.md',
    }, { kind: 'note', objectId: 'note_linked' }))
    const runDeleteSet = vi.fn(async () => true)
    const clearDraft = vi.fn()
    const openNotePanel = vi.fn()
    const showAppError = vi.fn()
    const ctx = context({
      noteRecords: [noteA, noteB],
      loadObjectReferrers: await indexedReferrerLoader([noteA, noteB, previousPage]),
      saveManyObjectMutations,
      runDeleteSet,
      clearDraft,
      openNotePanel,
      showAppError,
      editorStatesFor: () => ({ editorStates: { note: vi.fn(() => ({ dirty: false, valid: true })) } }),
    })

    await makeNoteOrchestrators(ctx).noteMergeNotes([noteA.id, noteB.id])

    expect(saveManyObjectMutations).toHaveBeenCalledWith(expect.objectContaining({
      source: 'orchestrator',
      mutations: expect.arrayContaining([
        expect.objectContaining({ type: 'save', kind: 'paper', previous: previousPage, errorPath: 'paper/paper_note_link.toml' }),
        expect.objectContaining({ type: 'save', kind: 'note', previous: noteA, object: expect.objectContaining({ id: noteA.id, body: expect.stringContaining('Beta body') }) }),
      ]),
    }))
    expect(runDeleteSet).not.toHaveBeenCalled()
    expect(clearDraft).not.toHaveBeenCalledWith(noteB.id)
    expect(openNotePanel).not.toHaveBeenCalled()
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'note/note_a.md' }))
  })

  it('a failed merged-away delete leaves the survivor unfocused and the merged-away note\'s draft alone', async () => {
    const noteA: NoteRecord = { ...createNote('Alpha', 'Alpha body'), id: 'note_a' }
    const noteB: NoteRecord = { ...createNote('Beta', 'Beta body'), id: 'note_b' }
    const clearDraft = vi.fn()
    const openNotePanel = vi.fn()
    const { runDeleteSet } = await mergeTwoNotes(noteA, noteB, { runDeleteSet: vi.fn(async () => false), clearDraft, openNotePanel })
    expect(runDeleteSet).toHaveBeenCalledWith('Merged notes', [expect.objectContaining({ kind: 'note', id: noteB.id })])
    expect(clearDraft).not.toHaveBeenCalledWith(noteB.id)
    expect(openNotePanel).not.toHaveBeenCalled()
  })

  it('merges the unsaved edits of every merged note: saves them first, then reads each note from its file', async () => {
    const noteA: NoteRecord = { ...createNote('Alpha', 'Alpha body'), id: 'note_a' }
    const noteB: NoteRecord = { ...createNote('Beta', 'Beta body'), id: 'note_b' }
    const files = new Map<string, NoteRecord>([[noteA.id, noteA], [noteB.id, noteB]])
    const saveObjectMutation = vi.fn(async (request: SaveObjectRequest) => {
      files.set(request.object.id, request.object as NoteRecord)
      return okObjectMutationReport()
    })
    const saveManyObjectMutations = vi.fn(async () => okObjectMutationReport())
    const runDeleteSet = vi.fn(async () => true)
    const ctx = context({
      runDeleteSet,
      noteRecords: [noteA, noteB],
      loadObjectReferrers: await indexedReferrerLoader([noteA, noteB]),
      loadObject: async (_kind, id) => files.get(id) ?? null,
      saveObjectMutation,
      saveManyObjectMutations,
      // The merged-away note has an unsaved body edit.
      draftField: vi.fn((key, field, fallback) => key === noteB.id && field === 'body' ? 'Beta body, edited and not saved yet' : fallback),
      editorStatesFor: () => ({ editorStates: { note: vi.fn((note: NoteRecord) => ({ dirty: note.id === noteB.id, valid: true })) } }),
    })

    await makeNoteOrchestrators(ctx).noteMergeNotes([noteA.id, noteB.id])

    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({ object: expect.objectContaining({ id: noteB.id, body: 'Beta body, edited and not saved yet' }) }))
    expect(saveObjectMutation.mock.invocationCallOrder[0]).toBeLessThan(at((saveManyObjectMutations.mock.invocationCallOrder as number[]), 0))
    const mutations = (saveManyObjectMutations.mock.calls[0] as unknown as [SaveManyRequest])[0].mutations
    const survivor = mutations.find((mutation) => mutation.type === 'save' && mutation.kind === 'note' && mutation.object.id === noteA.id)
    expect(survivor && survivor.type === 'save' ? (survivor.object as NoteRecord).body : '').toContain('Beta body, edited and not saved yet')
    expect(runDeleteSet).toHaveBeenCalledWith('Merged notes', [expect.objectContaining({ kind: 'note', id: noteB.id })])
  })

  it('a clone gets its own copy of the images its body shows (thumbnail and full image)', async () => {
    const note: NoteRecord = { ...createNote('Shot', 'Look\n\n[![Image](abc123-shot_thumb.webp)](abc123-shot.webp)'), id: 'note_src1' }
    const files = new Map<string, Uint8Array>([
      ['/vault/note/assets/note_src1/abc123-shot_thumb.webp', new Uint8Array([1])],
      ['/vault/note/assets/note_src1/abc123-shot.webp', new Uint8Array([2])],
    ])
    const { cloneId, writeBinaryFile, openObjectPanel } = await cloneOverFiles(note, files)

    expect(cloneId).not.toBe(note.id)
    expect(files.get(`/vault/note/assets/${cloneId}/abc123-shot_thumb.webp`)).toEqual(new Uint8Array([1]))
    expect(files.get(`/vault/note/assets/${cloneId}/abc123-shot.webp`)).toEqual(new Uint8Array([2]))
    // The panel opens once its images are there.
    expect(writeBinaryFile.mock.invocationCallOrder.at(-1)).toBeLessThan(at(openObjectPanel.mock.invocationCallOrder, 0))
  })

  it('a clone keeps its images after the original is deleted, also for sources naming the original\'s folder (FR81)', async () => {
    const note: NoteRecord = { ...createNote('Beds', '![bed](note/assets/note_mvimg/bed.png) ![plan](assets/note_mvimg/plan.png) ![sketch](sketch.png)'), id: 'note_mvimg' }
    const files = new Map<string, Uint8Array>([
      ['/vault/note/note_mvimg.md', new Uint8Array([0])],
      ['/vault/note/assets/note_mvimg/bed.png', new Uint8Array([1])],
      ['/vault/note/assets/note_mvimg/plan.png', new Uint8Array([2])],
      ['/vault/note/assets/note_mvimg/sketch.png', new Uint8Array([3])],
    ])
    const under = (prefix: string) => [...files.keys()].filter((path) => path === prefix || path.startsWith(`${prefix}/`))
    const { cloneId, cloneBody } = await cloneOverFiles(note, files)
    expect(cloneBody).toBe('![bed](bed.png) ![plan](plan.png) ![sketch](sketch.png)')

    // The original goes with its asset folder (a delete operation moves it into the trash).
    for (const file of under('/vault/note/assets/note_mvimg')) files.delete(file)
    expect(under('/vault/note/assets/note_mvimg')).toEqual([])
    const sources = [...cloneBody.matchAll(/!\[[^\]]*\]\(([^)]+)\)/gu)].map((match) => at(match, 1))
    expect(sources.map((source) => files.get(AssetManager.markdownSourceToVaultPath('/vault', cloneId, source)))).toEqual([new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])])
  })

  it('a clone says so when this device cannot copy its images, never opening with silently broken ones', async () => {
    const note: NoteRecord = { ...createNote('Shot', '![s](s.png)'), id: 'note_src2' }
    platformApiMock.mockReturnValue({})
    const showAppError = vi.fn()
    const ctx = context({ noteRecords: [note], showAppError })
    await makeNoteOrchestrators(ctx).noteDraftClone(note)
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ message: "The clone's images could not be copied: This device cannot copy note image files." }))
  })

  it('refuses to merge notes when the index cannot list their referrers', async () => {
    const noteA: NoteRecord = { ...createNote('Alpha', 'Alpha body'), id: 'note_a' }
    const noteB: NoteRecord = { ...createNote('Beta', 'Beta body'), id: 'note_b' }
    const { saveManyObjectMutations, showAppError } = await mergeTwoNotes(noteA, noteB, { loadObjectReferrers: async () => null })

    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ message: expect.stringContaining('vault index') }))
  })

  it('merges nothing when the merged-away notes\' images cannot be copied (they would be lost with them)', async () => {
    const noteA: NoteRecord = { ...createNote('Alpha', 'Alpha body'), id: 'note_a' }
    const noteB: NoteRecord = { ...createNote('Beta', 'Beta ![d](diagram.png)'), id: 'note_b' }
    platformApiMock.mockReturnValue({})
    const { saveManyObjectMutations, showAppError } = await mergeTwoNotes(noteA, noteB, { loadObjectReferrers: async () => [] })

    expect(saveManyObjectMutations).not.toHaveBeenCalled()
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ message: 'Unable to merge notes: their images could not be copied (This device cannot copy note image files.).' }))
  })

  it('removes copied note merge assets when a later merge mutation fails', async () => {
    const { noteA, noteB, writeBinaryFile, deleteFile, ctx } = noteMergeAssetFailureContext()

    await makeNoteOrchestrators(ctx).noteMergeNotes([noteA.id, noteB.id])

    expect(writeBinaryFile).toHaveBeenCalledWith('/vault/note/assets/note_a/diagram.png', new Uint8Array([1, 2, 3]))
    expect(deleteFile).toHaveBeenCalledWith('/vault/note/assets/note_a/diagram.png')
  })

  it('restores overwritten survivor note assets when a later merge mutation fails', async () => {
    const { noteA, noteB, writeBinaryFile, ctx } = noteMergeAssetFailureContext({
      survivorAssetBytes: [9, 8, 7],
    })

    await makeNoteOrchestrators(ctx).noteMergeNotes([noteA.id, noteB.id])

    expect(writeBinaryFile).toHaveBeenNthCalledWith(1, '/vault/note/assets/note_a/diagram.png', new Uint8Array([1, 2, 3]))
    expect(writeBinaryFile).toHaveBeenNthCalledWith(2, '/vault/note/assets/note_a/diagram.png', new Uint8Array([9, 8, 7]))
  })
})

function paperLinkedToNote(noteId: string): PaperRecord {
  return recordWithDefaults('paper', {
    id: 'paper_note_link',
    name: 'Planning',
    participants: [],
    rows: [{ rowId: 'row_1', type: 'note', objectId: noteId, height: 88, body: 'Linked note' }],
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    pinned: false,
  })
}

function noteMergeAssetFailureContext(options: { survivorAssetBytes?: number[] } = {}) {
  const noteA: NoteRecord = { ...createNote('Alpha', 'Alpha body'), id: 'note_a' }
  const noteB: NoteRecord = { ...createNote('Beta', '![diagram](diagram.png)'), id: 'note_b' }
  const assetBytesByPath = new Map<string, number[]>([
    ['/vault/note/assets/note_b/diagram.png', [1, 2, 3]],
  ])
  if (options.survivorAssetBytes) {
    assetBytesByPath.set('/vault/note/assets/note_a/diagram.png', options.survivorAssetBytes)
  }
  const readBinaryFile = vi.fn(async (path: string) => {
    const bytes = assetBytesByPath.get(path)
    if (bytes) return bytes
    throw new Error('missing')
  })
  const writeBinaryFile = vi.fn(async () => ({ ok: true as const }))
  const deleteFile = vi.fn(async () => ({ ok: true as const }))
  platformApiMock.mockReturnValue({ readBinaryFile, writeBinaryFile, deleteFile })

  const saveManyObjectMutations = vi.fn(async () => failedReport('delete failed', {
    kind: 'note',
    objectId: noteB.id,
    operation: 'delete',
    path: 'note/note_b.md',
  }, { kind: 'note', objectId: 'note_linked' }))
  const ctx = context({
    noteRecords: [noteA, noteB],
    loadObjectReferrers: async () => [],
    saveManyObjectMutations,
    editorStatesFor: () => ({ editorStates: { note: vi.fn(() => ({ dirty: false, valid: true })) } }),
  })

  return { noteA, noteB, readBinaryFile, writeBinaryFile, deleteFile, ctx }
}


