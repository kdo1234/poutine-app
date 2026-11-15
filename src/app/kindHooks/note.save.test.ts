// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNote } from '../../domain/markdown'
import { noteDraftReferences, noteDraftTags, noteEditorState } from '../../domain/objectEditorState'
import { vaultPathForObject } from '../../domain/objectSchemas'
import type { NoteRecord } from '../../domain/types'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { vaultWriteErrorEntry } from '../../services/vaultFileErrorMessage'
import { captureWrites, emptyCapture, expectSameWrite, flush, goldenDraftField, goldenNow, goldenVaultId, type GoldenCapture } from '../../test/kindSaveGolden'
import { testReadModelReader } from '../../test/readModelTestClient'
import { failedReport } from '../../test/recordFixtures'
import { bindVaultDeletedLocally, draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import { saveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import { kindSaveFields, dispatchKindSave, runKindSave, type KindSaveContext, type KindSaveDispatch } from '../orchestrators/kindSave'
import { createPendingTargetStore } from '../pendingReferenceTargets'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { noteSaveHooks, type NoteSaveHookContext } from './note.save'
import type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'

const expected: SaveFieldSpec[] = [{ key: 'body', type: 'text' }, { key: 'taskId', type: 'reference', references: 'task', whenEmpty: 'absent' }, { key: 'people', type: 'list', items: 'ids', references: 'person', whenEmpty: 'absent' },
{ key: 'projectId', type: 'reference', references: 'project', whenEmpty: 'absent' }, { key: 'transcriptId', type: 'reference', references: 'transcript', whenEmpty: 'absent' },
{ key: 'sourceId', type: 'reference', references: 'source', whenEmpty: 'absent' }, { key: 'sourceQuoteText', type: 'text', whenEmpty: 'absent' },
{ key: 'sourcePaperId', type: 'reference', references: 'paper', whenEmpty: 'absent' }, { key: 'tags', type: 'list', items: 'tags', whenEmpty: 'absent' }]

describe('note save fields', () => {
  it('are the schema fields, in order', () => expect(kindSaveFields('note')).toEqual(expected))
})

const noteSaveSpec = (ctx: NoteSaveHookContext & { noteRecords: NoteRecord[] }) => assembleKindSaveSpec('note', noteSaveHooks, ctx, { records: ctx.noteRecords, draftField: ctx.draftField })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(goldenNow) })
afterEach(() => { vi.useRealTimers(); bindVaultDeletedLocally(goldenVaultId, null) })

type Fail = Parameters<typeof captureWrites>[1]
const failures: Array<[string, NonNullable<Fail>]> = [
  ['a failed report', () => failedReport('write failed', {}, { kind: 'task', objectId: 'x' })],
  ['a rejected write', () => Promise.reject(new Error('disk gone'))],
]

// ---- note ----

const noteAlias: Record<string, string> = {}
const taskId = 'task_260101_aaaa'
const projectId = 'project_260101_aaaa'
const transcriptId = 'transcript_260101_120000_aaaa'
const personA = 'person_260101_aaaa'
const personB = 'person_260101_bbbb'

function noteHarness(capture: GoldenCapture, note: NoteRecord, drafts: Record<string, unknown>, options: { loaded?: boolean; ready?: boolean; fail?: Fail; pending?: boolean; sequence?: number } = {}) {
  const records = options.loaded === false ? [] : [note]
  const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
  if (options.pending) pendingSingleReferenceTargets.set(`note:${note.id}`, { recordId: 'task_owner', draftFieldName: 'noteRef', refKind: 'note' } as PendingSingleReferenceTarget)
  return {
    workspaceReady: options.ready !== false,
    sessionVaultId: goldenVaultId,
    readModel: testReadModelReader(null),
    noteRecords: records,
    draftField: goldenDraftField(drafts, noteAlias),
    ...captureWrites(capture, options.fail),
    editorStatesFor: (_view: unknown, frozen: unknown) => ({ editorStates: { note: (r: NoteRecord) => noteEditorState(r, { noteRecords: records, draftField: frozen as never }) } }),
    nextNoteSequenceForTask: (id: string, excluded?: string) => { capture.other.push(['sequence', id, excluded]); return 41 },
    pendingSingleReferenceTargets,
    patchDrafts: (key: string, fields: Record<string, unknown>) => { capture.other.push(['patchDrafts', key, fields]) },
  }
}
type NoteHarness = ReturnType<typeof noteHarness>

// Frozen old body (noteOrchestrators.saveNoteDraft), verbatim from the run's start.
async function oldSaveNoteDraft(ctx: NoteHarness, note: NoteRecord): Promise<KindSaveDispatch> {
  const refused = { dispatched: false, written: Promise.resolve(false) }
  if (!ctx.workspaceReady) return refused
  const frozen = draftFieldSnapshot(ctx.draftField)
  const body = frozen(note.id, 'body', note.body)
  const { taskId, projectId, transcriptId, people: peopleIds } = noteDraftReferences(note, frozen)
  const valid = await resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, frozen).editorStates.note(note).valid)
  if (!valid) return refused
  const existing = ctx.noteRecords.find((record) => record.id === note.id)
  const updatedAt = new Date().toISOString()
  const tags = noteDraftTags(note, frozen)
  const savedNote: NoteRecord = {
    ...note,
    body,
    sequence: existing?.sequence ?? note.sequence ?? (taskId ? await ctx.nextNoteSequenceForTask(taskId, note.id) : 0),
    taskId: taskId || undefined,
    people: peopleIds,
    projectId: projectId || undefined,
    transcriptId: transcriptId || undefined,
    updatedAt,
  }
  if (tags.length > 0) savedNote.tags = tags
  else delete savedNote.tags
  const savedRecord = savedNote
  if (draftSaveLostToLocalDelete(savedRecord.id, ctx.sessionVaultId)) return refused
  const path = vaultPathForObject('note', savedRecord.id)
  const written = (async () => {
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('note', savedRecord, existing, 'orchestrator', path))
      throwIfMutationFailed(report)
      const target = ctx.pendingSingleReferenceTargets.take([`note:${savedRecord.id}`])
      if (target && target.refKind === 'note') ctx.patchDrafts(target.recordId, { [target.draftFieldName]: savedRecord.id })
      return true
    } catch (error) {
      ctx.showAppError(vaultWriteErrorEntry(path, error, 'object-save-failed', 'note'), { supersedes: 'save' })
      return false
    }
  })()
  return { dispatched: true, written }
}

const noteSaveContext = (ctx: NoteHarness): KindSaveContext<'note'> => ({ workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.noteRecords, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })
const baseNote = (patch: Partial<NoteRecord> = {}): NoteRecord => ({ ...createNote('Title', 'Body'), id: 'note_260101_120000_aaaa', sequence: 3, sourceId: 'source_260101_aaaa', sourceQuoteText: 'quoted', mergedIds: ['note_old'], ...patch })

async function bothNote(note: NoteRecord, drafts: Record<string, unknown>, options: Parameters<typeof noteHarness>[3] = {}) {
  const before = emptyCapture()
  const after = emptyCapture()
  const oldCtx = noteHarness(before, note, drafts, options)
  const oldDispatch = await oldSaveNoteDraft(oldCtx, note)
  before.result = oldDispatch.dispatched
  const oldWritten = await oldDispatch.written
  const newCtx = noteHarness(after, note, drafts, options)
  const newDispatch = await dispatchKindSave(noteSaveSpec(newCtx), note, noteSaveContext(newCtx))
  after.result = newDispatch.dispatched
  const newWritten = await newDispatch.written
  await flush()
  return { before, after, oldWritten, newWritten }
}

describe('note: old and new write the same bytes, and report the write', () => {
  it.each<[string, Partial<NoteRecord>, Record<string, unknown>]>([
    ['no drafts', {}, {}],
    ['body', {}, { body: 'New\n\nbody' }],
    ['body emptied', {}, { body: '' }],
    ['task picked', {}, { taskId }],
    ['task cleared', { taskId }, { taskId: '' }],
    ['project picked', {}, { projectId }],
    ['project cleared', { projectId }, { projectId: '' }],
    ['transcript picked', {}, { transcriptId }],
    ['transcript cleared', { transcriptId }, { transcriptId: '' }],
    ['people set', {}, { people: [personA, personB] }],
    ['people duplicates removed', {}, { people: [personA, personA] }],
    ['people emptied', { people: [personA] }, { people: [] }],
    ['tags set in lower case', {}, { tags: ['Alpha', 'beta'] }],
    ['tags emptied leave the file', { tags: ['x'] }, { tags: [] }],
    ['tags kept with no draft', { tags: ['x'] }, {}],
    ['no tags stay out', { tags: undefined }, {}],
    ['sequence kept from the record', { sequence: 9 }, { taskId }],
    ['no sequence, no task: 0', { sequence: undefined }, {}],
    ['planted machine drafts stay out', {}, { sequence: 77, sourceChatId: 'x', sourceChatMessageId: 'x', sourcePaperRowId: 'x', mergedIds: [] }],
  ])('%s', async (_name, patch, drafts) => {
    const { before, after, oldWritten, newWritten } = await bothNote(baseNote(patch), drafts)
    expectSameWrite(before, after)
    expect(after.writes).toHaveLength(1)
    expect(newWritten).toBe(oldWritten)
    expect(newWritten).toBe(true)
  })
  it('new note with a task asks for a sequence', async () => {
    const { before, after } = await bothNote(baseNote({ sequence: undefined }), { taskId }, { loaded: false })
    expectSameWrite(before, after)
    expect(after.other).toEqual([['sequence', taskId, 'note_260101_120000_aaaa']])
    expect(after.writes[0]?.object).toMatchObject({ sequence: 41 })
  })
  it('a note not loaded keeps the sequence it has', async () => {
    const { before, after } = await bothNote(baseNote({ sequence: 9 }), { taskId }, { loaded: false })
    expectSameWrite(before, after)
    expect(after.other).toEqual([])
    expect(after.writes[0]?.object).toMatchObject({ sequence: 9 })
  })
  it('a pending reference is filled after the write', async () => {
    const { before, after } = await bothNote(baseNote(), {}, { pending: true })
    expectSameWrite(before, after)
    expect(after.other).toEqual([['patchDrafts', 'task_owner', { noteRef: 'note_260101_120000_aaaa' }]])
  })
  it.each<[string, Record<string, unknown>]>([['task', { taskId: 'typed' }], ['project', { projectId: 'typed' }], ['transcript', { transcriptId: 'typed' }], ['people', { people: ['typed'] }], ['picker text', { peopleInput: 'typed' }]])('invalid: unpicked %s', async (_name, drafts) => {
    const { before, after, newWritten } = await bothNote(baseNote(), drafts)
    expectSameWrite(before, after)
    expect(after.result).toBe(false)
    expect(newWritten).toBe(false)
  })
  it('closed vault', async () => { const { before, after, newWritten } = await bothNote(baseNote(), {}, { ready: false }); expectSameWrite(before, after); expect(newWritten).toBe(false) })
  it('deleted here: refused, written false', async () => {
    bindVaultDeletedLocally(goldenVaultId, () => true)
    const { before, after, newWritten } = await bothNote(baseNote(), { body: 'x' })
    expectSameWrite(before, after); expect(after.result).toBe(false); expect(newWritten).toBe(false); expect(after.writes).toHaveLength(0)
  })
  it.each(failures)('%s: dispatched, written false, same error', async (_name, fail) => {
    const { before, after, oldWritten, newWritten } = await bothNote(baseNote(), { body: 'x' }, { fail })
    expectSameWrite(before, after); expect(after.result).toBe(true); expect(newWritten).toBe(false); expect(newWritten).toBe(oldWritten); expect(after.errors).toHaveLength(1)
  })
  it('a mechanical rewrite keeps the note updatedAt; a user edit sets it (L1555)', async () => {
    const stamped = baseNote({ updatedAt: '2025-01-01T00:00:00.000Z' })
    const saveWith = async (drafts: Record<string, unknown>) => {
      const capture = emptyCapture()
      const ctx = noteHarness(capture, stamped, drafts)
      await (await dispatchKindSave(noteSaveSpec(ctx), stamped, noteSaveContext(ctx))).written
      return capture.writes[0]?.object as NoteRecord
    }
    const mechanical = await saveWith({ body: 'renamed link', mechanicalWrite: true })
    expect(mechanical.body).toBe('renamed link')
    expect(mechanical.updatedAt).toBe('2025-01-01T00:00:00.000Z')
    const user = await saveWith({ body: 'typed' })
    expect(user.body).toBe('typed')
    expect(user.updatedAt).toBe(goldenNow.toISOString())
  })
  it('written resolves only after the file is written (a merge reads it next)', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const after = emptyCapture()
    const ctx = noteHarness(after, baseNote(), {})
    const save = ctx.saveObjectMutation
    ctx.saveObjectMutation = async (request) => { await gate; return save(request) }
    const dispatch = await dispatchKindSave(noteSaveSpec(ctx), baseNote(), noteSaveContext(ctx))
    let settled = false
    void dispatch.written.then(() => { settled = true })
    await flush()
    expect(dispatch.dispatched).toBe(true)
    expect(settled).toBe(false)
    release()
    expect(await dispatch.written).toBe(true)
  })
  it('drafts are read before the wait: a panel closing during validity keeps them', async () => {
    const drafts: Record<string, unknown> = { body: 'typed' }
    const after = emptyCapture()
    const ctx = noteHarness(after, baseNote(), drafts)
    const result = runKindSave(noteSaveSpec(ctx), baseNote(), noteSaveContext(ctx))
    delete drafts.body
    await result
    await flush()
    expect(after.writes[0]?.object).toMatchObject({ body: 'typed' })
  })
})

