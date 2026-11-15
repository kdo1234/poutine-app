// @vitest-environment node
import { appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { userFacingError } from '../../domain/errorText/errorCore'
import { createNote, createTask } from '../../domain/markdown'
import { paperEditorState } from '../../domain/objectEditorState'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { referenceDraftValueId } from '../../domain/referenceDraft'
import { deepEqual } from '../../domain/deepEqual'
import { noteRecordWithPaperRowSource, paperRowWithSyncedObjectFields, taskRecordWithPaperRowSource } from '../../domain/paperSourceLinks'
import type { NoteRecord, PaperRecord, TaskRecord, WorkspaceObject } from '../../domain/types'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { captureWrites, emptyCapture, expectSameWrite as expectSameBytes, flush, goldenDraftField, goldenNow, goldenVaultId, type GoldenCapture } from '../../test/kindSaveGolden'
import { testReadModelReader } from '../../test/readModelTestClient'
import { failedReport } from '../../test/recordFixtures'
import { bindVaultDeletedLocally, draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import { saveManySaveMutation, saveObjectMutationRequest, throwIfMutationFailed, type SaveManyRequest } from '../objectMutationCoordinator'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import { kindSaveFields, dispatchKindSave, type KindSaveContext } from '../orchestrators/kindSave'
import { paperSaveHooks, type PaperSaveHookContext } from './paper.save'
import type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'

const expected: SaveFieldSpec[] = [{ key: 'date', type: 'text', missingAs: '' }, { key: 'name', type: 'text' }, { key: 'projectId', type: 'reference', references: 'project', whenEmpty: 'absent' }, { key: 'layout', type: 'text', whenEmpty: 'absent' }]

describe('paper save fields', () => {
  it('are the schema fields, in order', () => expect(kindSaveFields('paper')).toEqual(expected))
})

const paperSaveSpec = (ctx: PaperSaveHookContext & { paperRecords: PaperRecord[] }) => assembleKindSaveSpec('paper', paperSaveHooks, ctx, { records: ctx.paperRecords, draftField: ctx.draftField })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(goldenNow) })
afterEach(() => { vi.useRealTimers(); bindVaultDeletedLocally(goldenVaultId, null) })

type Fail = Parameters<typeof captureWrites>[1]
const failures: Array<[string, NonNullable<Fail>]> = [
  ['a failed report', () => failedReport('write failed', {}, { kind: 'task', objectId: 'x' })],
  ['a rejected write', () => Promise.reject(new Error('disk gone'))],
]

const taskId = 'task_260101_aaaa'
const projectId = 'project_260101_aaaa'
const personA = 'person_260101_aaaa'
// ---- paper ----

const paperAlias: Record<string, string> = {}
const linkedTask = (): TaskRecord => ({ ...createTask('Linked', { id: 'task_260101_bbbb' }) })
const linkedNote = (): NoteRecord => ({ ...createNote('Linked note', 'Linked note'), id: 'note_260101_120000_bbbb' })
const paperId = 'paper_260101_120000_aaaa'
const taskRow = { rowId: 'row_a', type: 'task', objectId: 'task_260101_bbbb', title: 'Row text' }
const noteRow = { rowId: 'row_b', type: 'note', objectId: 'note_260101_120000_bbbb', body: 'Note row' }
const plainRow = { rowId: 'row_c', type: 'task', title: 'Plain' }
const basePaper = (patch: Partial<PaperRecord> = {}): PaperRecord => ({ id: paperId, date: '2026-01-01', name: 'Paper', participants: [personA], taskId, rows: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', pinned: false, archived: false, ...patch } as PaperRecord)

function paperHarness(capture: GoldenCapture, paper: PaperRecord, drafts: Record<string, unknown>, options: { loaded?: boolean; previous?: PaperRecord; ready?: boolean; fail?: Fail; loadFails?: boolean; viewFails?: boolean; objects?: Array<WorkspaceObject | null> } = {}) {
  const records = options.loaded === false ? [] : [options.previous ?? paper]
  return {
    workspaceReady: options.ready !== false,
    sessionVaultId: goldenVaultId,
    readModel: testReadModelReader(null),
    paperRecords: records,
    draftField: goldenDraftField(drafts, paperAlias),
    ...captureWrites(capture, options.fail),
    editorStatesFor: (_view: unknown, frozen: unknown) => {
      if (options.viewFails) throw new Error('index gone')
      return { editorStates: { paper: (r: PaperRecord) => paperEditorState(r, { paperRecords: records, draftField: frozen as never }) } }
    },
    loadObjects: async (requests: readonly { kind: string; id: string }[]) => {
      capture.other.push(['loadObjects', requests.map((request) => request.id)])
      if (options.loadFails) throw new Error('read failed')
      return options.objects ?? requests.map((request) => (request.kind === 'task' ? linkedTask() : linkedNote()))
    },
  }
}
/** The hand save keeps `layout: 'grid'` and an undefined project in the object; the skeleton leaves both out. The bytes written must be the same. */
const withoutGridLayout = (capture: GoldenCapture): GoldenCapture => ({ ...capture, writes: capture.writes.map((write) => ({ ...write, object: (write.object as { layout?: string }).layout === 'grid' ? Object.fromEntries(Object.entries(write.object).filter(([key]) => key !== 'layout')) as typeof write.object : write.object })) })
const samePaperWrite = (before: GoldenCapture, after: GoldenCapture) => expectSameBytes(withoutGridLayout(before), withoutGridLayout(after), { emptyIsAbsent: true })

type PaperHarness = ReturnType<typeof paperHarness>

// Frozen old body (paperOrchestrators.paperSave and linkedObjectUpdatesFromPaperRows), verbatim from the run's start.
async function oldPaperDraftSave(ctx: PaperHarness, record: PaperRecord): Promise<boolean> {
  if (!ctx.workspaceReady) return false
  const projectDraft = ctx.draftField(record.id, 'projectId', record.projectId ?? '') as string
  const layoutDraft = ctx.draftField(record.id, 'layout', record.layout ?? 'grid') as PaperRecord['layout']
  const nameDraft = ctx.draftField(record.id, 'name', record.name) as string
  const dateDraft = ctx.draftField(record.id, 'date', record.date ?? '') as string
  const drafts = draftFieldSnapshot(ctx.draftField)
  const resolved = await resolveReadModelView(ctx.readModel, (view) => (
    ctx.editorStatesFor(view, drafts).editorStates.paper(record).valid
      ? { projectId: referenceDraftValueId(projectDraft, 'project') }
      : null
  )).catch(() => null)
  if (!resolved) return false
  const { projectId: resolvedProjectId } = resolved
  const existing = ctx.paperRecords.find((item) => item.id === record.id)
  const savedBase: PaperRecord = {
    ...record,
    name: nameDraft,
    date: dateDraft,
    ...(resolvedProjectId ? { projectId: resolvedProjectId } : { projectId: undefined }),
    ...(layoutDraft === 'freeform' ? { layout: 'freeform' as const } : { layout: 'grid' as const }),
    updatedAt: new Date().toISOString(),
  }
  const syncedRows = savedBase.rows.map((row) => row.objectId ? paperRowWithSyncedObjectFields(row) : row)
  const saved: PaperRecord = { ...savedBase, rows: syncedRows }
  const path = vaultPathForObject('paper', saved.id)
  try {
    const linkedUpdates = await oldLinkedUpdates(ctx, existing, saved)
    if (draftSaveLostToLocalDelete(saved.id, ctx.sessionVaultId)) return false
    const mutations: SaveManyRequest['mutations'] = [
      saveObjectMutationRequest({ kind: 'paper', object: saved, ...(existing ? { previous: existing } : {}), errorPath: path }),
      ...linkedUpdates.map((update) => saveManySaveMutation(update.kind, update.updated, update.previous, vaultPathForObject(update.kind, update.updated.id))),
    ]
    const report = await ctx.saveManyObjectMutations({ source: 'orchestrator', mutations })
    throwIfMutationFailed(report)
    return true
  } catch (error) {
    ctx.showAppError(appErrorDetailEntry(path, userFacingError(error, { action: 'save the paper' })), { supersedes: 'save' })
    return false
  }
}

async function oldLinkedUpdates(ctx: PaperHarness, previous: PaperRecord | undefined, page: PaperRecord) {
  const updates: Array<{ kind: 'task' | 'note'; previous: TaskRecord | NoteRecord; updated: TaskRecord | NoteRecord }> = []
  const previousRows = new Map((previous?.rows ?? []).map((row) => [row.rowId, row]))
  const now = page.updatedAt
  const linked = page.rows.filter((row) => row.objectId)
  if (linked.length === 0) return updates
  const loaded = await ctx.loadObjects(linked.map((row) => ({ kind: row.type, id: row.objectId as string })))
  for (const [index, row] of linked.entries()) {
    const previousRow = previousRows.get(row.rowId)
    const rowChanged = !deepEqual(previousRow, row)
    const existing = loaded[index]
    if (!existing) continue
    if (row.type === 'task') {
      const existingTask = existing as TaskRecord
      const missingBacklink = existingTask.sourcePaperId !== page.id || existingTask.sourcePaperRowId !== row.rowId
      if (!rowChanged && !missingBacklink) continue
      const updated = taskRecordWithPaperRowSource(existingTask, page, row, now)
      if (deepEqual(existingTask, updated)) continue
      updates.push({ kind: 'task', previous: existingTask, updated })
    } else {
      const existingNote = existing as NoteRecord
      const missingBacklink = existingNote.sourcePaperId !== page.id || existingNote.sourcePaperRowId !== row.rowId
      if (!rowChanged && !missingBacklink) continue
      const updated = noteRecordWithPaperRowSource(existingNote, page, row, now)
      if (deepEqual(existingNote, updated)) continue
      updates.push({ kind: 'note', previous: existingNote, updated })
    }
  }
  return updates
}

const paperSaveContext = (ctx: PaperHarness): KindSaveContext<'paper'> => ({ workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.paperRecords, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })

/** The wrapper a card pastes: paper's promise is the write's, since the native editor opens only after it. */
async function newPaperDraftSave(ctx: PaperHarness, record: PaperRecord) {
  const dispatch = await dispatchKindSave(paperSaveSpec(ctx as unknown as Parameters<typeof paperSaveSpec>[0]), record, paperSaveContext(ctx))
  return dispatch.dispatched && dispatch.written
}

async function bothPaper(paper: PaperRecord, drafts: Record<string, unknown>, options: Parameters<typeof paperHarness>[3] = {}) {
  const before = emptyCapture()
  const after = emptyCapture()
  before.result = await oldPaperDraftSave(paperHarness(before, paper, drafts, options), paper)
  after.result = await newPaperDraftSave(paperHarness(after, paper, drafts, options), paper)
  await flush()
  return { before, after }
}

describe('paper: old and new write the same batch', () => {
  it("a paper's date edited alone is saved", async () => {
    const paper = basePaper({ date: '2026-01-01' })
    const { before, after } = await bothPaper(paper, { date: '2026-03-03' }, { previous: paper })
    samePaperWrite(before, after)
    for (const run of [before, after]) {
      expect(run.writes).toHaveLength(1)
      expect(run.writes[0]?.object).toMatchObject({ date: '2026-03-03', name: paper.name, participants: paper.participants, taskId: paper.taskId })
    }
    const draftField = goldenDraftField({ date: '2026-03-03' }, paperAlias) as (key: string, field: string, fallback: unknown) => unknown
    expect(paperEditorState(paper, { paperRecords: [paper], draftField: draftField as never }).dirty).toBe(true)
  })
  it.each<[string, Partial<PaperRecord>, Record<string, unknown>]>([
    ['no drafts', {}, {}],
    ['name', {}, { name: 'New' }],
    ['date', {}, { date: '2026-02-02' }],
    ['project picked', {}, { projectId }],
    ['project cleared', { projectId }, { projectId: '' }],
    ['layout freeform', {}, { layout: 'freeform' }],
    ['layout back to grid leaves the key out', { layout: 'freeform' }, { layout: 'grid' }],
    ['layout garbage leaves the key out', { layout: 'freeform' }, { layout: 'other' }],
    ['freeform kept with no draft', { layout: 'freeform' }, {}],
    ['planted machine drafts stay out', {}, { taskId: 'task_x', participants: [], rows: [{ rowId: 'x' }] }],
  ])('%s', async (_name, patch, drafts) => {
    const { before, after } = await bothPaper(basePaper(patch), drafts)
    samePaperWrite(before, after)
    expect(after.writes).toHaveLength(1)
    expect(after.result).toBe(true)
  })
  it('a missing date saves as empty', async () => {
    const { before, after } = await bothPaper(basePaper({ date: undefined } as Partial<PaperRecord>), {}, {})
    samePaperWrite(before, after)
    expect((after.writes[0]?.object as PaperRecord).date).toBe('')
  })
  it('new paper: no previous', async () => {
    const { before, after } = await bothPaper(basePaper(), {}, { loaded: false })
    samePaperWrite(before, after)
    expect(after.writes[0]?.previous).toBeUndefined()
  })
  it('rows linking a task and a note: backlinks go in the one batch, in order', async () => {
    const paper = basePaper({ rows: [taskRow, noteRow, plainRow] as never })
    const { before, after } = await bothPaper(paper, {}, { previous: basePaper() })
    samePaperWrite(before, after)
    expect(after.writes.map((write) => write.kind)).toEqual(['paper', 'task', 'note'])
    expect((after.writes[1]?.object as TaskRecord).sourcePaperId).toBe(paperId)
  })
  it('an unchanged row with its backlink writes no companion', async () => {
    const paper = basePaper({ rows: [taskRow] as never })
    const task = taskRecordWithPaperRowSource(linkedTask(), paper, paperRowWithSyncedObjectFields(taskRow as never), goldenNow.toISOString())
    const { before, after } = await bothPaper(paper, {}, { objects: [task] })
    samePaperWrite(before, after)
    expect(after.writes).toHaveLength(1)
  })
  it('a linked object that is gone is skipped', async () => {
    const { before, after } = await bothPaper(basePaper({ rows: [taskRow] as never }), {}, { previous: basePaper(), objects: [null] })
    samePaperWrite(before, after)
    expect(after.writes).toHaveLength(1)
  })
  it('a failed read of the linked objects shows the save error and writes nothing', async () => {
    const { before, after } = await bothPaper(basePaper({ rows: [taskRow] as never }), {}, { previous: basePaper(), loadFails: true })
    samePaperWrite(before, after)
    expect(after.result).toBe(false)
    expect(after.errors).toHaveLength(1)
    expect(after.writes).toHaveLength(0)
  })
  it('invalid: unpicked project text', async () => { const { before, after } = await bothPaper(basePaper(), { projectId: 'typed' }); samePaperWrite(before, after); expect(after.result).toBe(false) })
  it('validity that throws refuses quietly', async () => { const { before, after } = await bothPaper(basePaper(), {}, { viewFails: true }); samePaperWrite(before, after); expect(after.result).toBe(false); expect(after.errors).toHaveLength(0) })
  it('closed vault', async () => { const { before, after } = await bothPaper(basePaper(), {}, { ready: false }); samePaperWrite(before, after); expect(after.result).toBe(false) })
  it('deleted here during the read of linked objects: refused', async () => {
    bindVaultDeletedLocally(goldenVaultId, () => true)
    const { before, after } = await bothPaper(basePaper({ rows: [taskRow] as never }), {}, { previous: basePaper() })
    samePaperWrite(before, after); expect(after.result).toBe(false); expect(after.writes).toHaveLength(0)
    expect(after.other).toEqual(before.other)
  })
  it.each(failures)('%s: false, same error', async (_name, fail) => { const { before, after } = await bothPaper(basePaper(), { name: 'x' }, { fail }); samePaperWrite(before, after); expect(after.result).toBe(false); expect(after.errors).toHaveLength(1) })
  it('the promise is the write: it settles only after the batch', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const after = emptyCapture()
    const ctx = paperHarness(after, basePaper(), {})
    const save = ctx.saveManyObjectMutations
    ctx.saveManyObjectMutations = async (request) => { await gate; return save(request) }
    let settled = false
    const pending = newPaperDraftSave(ctx, basePaper()).then((value) => { settled = true; return value })
    await flush()
    expect(settled).toBe(false)
    release()
    expect(await pending).toBe(true)
  })
})
