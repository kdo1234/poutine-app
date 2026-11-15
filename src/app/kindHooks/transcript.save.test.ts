// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transcriptEditorState } from '../../domain/objectEditorState'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { referenceDraftValueId, referenceListDraftIds } from '../../domain/referenceDraft'
import type { TranscriptRecord } from '../../domain/types'
import { formatTaskSuggestions, parseTaskSuggestionDraft } from '../../eval/taskSuggestionParsing'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { vaultWriteErrorEntry } from '../../services/vaultFileErrorMessage'
import { captureWrites, emptyCapture, expectSameWrite, flush, goldenDraftField, goldenNow, goldenVaultId, type GoldenCapture } from '../../test/kindSaveGolden'
import { testReadModelReader } from '../../test/readModelTestClient'
import { failedReport } from '../../test/recordFixtures'
import { bindVaultDeletedLocally, draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import { saveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import { dispatchKindSave, kindSaveFields, runKindSave, type KindSaveCall, type KindSaveContext } from '../orchestrators/kindSave'
import { transcriptNotLoadedMessage } from '../transcriptPanelHelpers'
import { transcriptSaveHooks } from './transcript.save'
import type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'

const expected: SaveFieldSpec[] = [
  { key: 'name', type: 'text' }, { key: 'date', type: 'text' },
  { key: 'projectId', type: 'reference', references: 'project', whenEmpty: 'absent' }, { key: 'taskId', type: 'reference', references: 'task', whenEmpty: 'absent' },
  { key: 'participants', type: 'list', items: 'ids', references: 'person' },
  { key: 'transcript', type: 'text', keepDraftAfterSave: true },
  { key: 'taskSuggestions', type: 'text', draftCodec: 'suggestionText', keepDraftAfterSave: true },
]

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(goldenNow) })
afterEach(() => { vi.useRealTimers(); bindVaultDeletedLocally(goldenVaultId, null) })

const alias: Record<string, string> = {}
const projectId = 'project_260101_aaaa'
const taskId = 'task_260101_aaaa'
const personA = 'person_260101_aaaa'
const suggestion = { title: 'Do it', assignees: [personA], urgent: false }

type Fail = Parameters<typeof captureWrites>[1]
type Options = { loaded?: boolean; ready?: boolean; fail?: Fail; persisted?: boolean }
type Overrides = Partial<Pick<TranscriptRecord, 'transcript' | 'taskSuggestions' | 'speechSegments'>>
type Callbacks = { onPersisted?: () => void; onFailed?: () => void; previous?: TranscriptRecord }

function harness(capture: GoldenCapture, record: TranscriptRecord, drafts: Record<string, unknown>, options: Options = {}) {
  const records = options.loaded === false ? [] : [record]
  return {
    workspaceReady: options.ready !== false,
    sessionVaultId: goldenVaultId,
    readModel: testReadModelReader(null),
    transcriptRecords: records,
    isPersisted: () => options.persisted === true,
    draftField: goldenDraftField(drafts, alias),
    ...captureWrites(capture, options.fail),
    editorStatesFor: (_view: unknown, frozen: unknown) => ({
      editorStates: { transcript: (r: TranscriptRecord) => transcriptEditorState(r, {
        transcriptRecords: records,
        draftField: frozen as never,
        transcriptProjectDraftValue: (t: TranscriptRecord) => (frozen as (k: string, f: string, d: unknown) => string)(t.id, 'projectId', t.projectId ?? ''),
        transcriptTaskDraftValue: (t: TranscriptRecord) => (frozen as (k: string, f: string, d: unknown) => string)(t.id, 'taskId', t.taskId ?? ''),
      } as never) },
    }),
  }
}
type Harness = ReturnType<typeof harness>

// The hand save, frozen as it was before the skeleton took it (the helper bodies are deleted from the app).
function oldDraftFor(draftField: (k: string, f: string, d: unknown) => unknown, record: TranscriptRecord, overrides: Overrides = {}): TranscriptRecord {
  const segments = overrides.speechSegments ?? draftField(record.id, 'speechSegments', record.speechSegments) as TranscriptRecord['speechSegments']
  return {
    ...record,
    name: draftField(record.id, 'name', record.name) as string,
    date: draftField(record.id, 'date', record.date) as string,
    projectId: referenceDraftValueId(draftField(record.id, 'projectId', record.projectId ?? ''), 'project') || undefined,
    taskId: referenceDraftValueId(draftField(record.id, 'taskId', record.taskId ?? ''), 'task') || undefined,
    participants: referenceListDraftIds(draftField(record.id, 'participants', record.participants), 'person'),
    transcript: overrides.transcript ?? draftField(record.id, 'transcript', record.transcript) as string,
    taskSuggestions: overrides.taskSuggestions ?? parseTaskSuggestionDraft(draftField(record.id, 'taskSuggestions', formatTaskSuggestions(record.taskSuggestions)) as string),
    ...(segments && Object.keys(segments).length > 0 ? { speechSegments: segments } : {}),
    updatedAt: new Date().toISOString(),
  }
}

function oldPersist(ctx: Harness, record: TranscriptRecord, callbacks: { onPersisted?: () => void; onFailed?: (error: unknown) => void; previous?: TranscriptRecord }) {
  const existing = ctx.transcriptRecords.find((item) => item.id === record.id) ?? callbacks.previous
  if (!existing && ctx.isPersisted()) {
    callbacks.onFailed?.(new Error(transcriptNotLoadedMessage))
    return
  }
  void (async () => {
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('transcript', record, existing, 'orchestrator', vaultPathForObject('transcript', record.id)))
      throwIfMutationFailed(report)
      callbacks.onPersisted?.()
    } catch (error) {
      callbacks.onFailed?.(error)
    }
  })()
}

async function oldTranscriptDraftSave(ctx: Harness, record: TranscriptRecord, overrides?: Overrides, callbacks?: Callbacks) {
  if (!ctx.workspaceReady) return false
  const drafts = draftFieldSnapshot(ctx.draftField)
  const saved = await resolveReadModelView(ctx.readModel, (view) => (
    ctx.editorStatesFor(view, drafts).editorStates.transcript(record).valid ? oldDraftFor(drafts as never, record, overrides) : null
  ))
  if (!saved) return false
  if (draftSaveLostToLocalDelete(saved.id, ctx.sessionVaultId)) return false
  oldPersist(ctx, saved, {
    previous: callbacks?.previous,
    onPersisted: () => { callbacks?.onPersisted?.() },
    onFailed: (error) => {
      ctx.showAppError(vaultWriteErrorEntry(vaultPathForObject('transcript', saved.id), error, 'object-save-failed', 'transcript'), { supersedes: 'save' })
      callbacks?.onFailed?.()
    },
  })
  return true
}

const saveContext = (ctx: Harness): KindSaveContext<'transcript'> => ({ workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.transcriptRecords, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })
const specFor = (ctx: Harness) => assembleKindSaveSpec('transcript', transcriptSaveHooks, { readModel: ctx.readModel, draftField: ctx.draftField, editorStatesFor: ctx.editorStatesFor as never, isWorkspaceObjectPersisted: ctx.isPersisted }, { records: ctx.transcriptRecords, draftField: ctx.draftField })
const base = (patch: Partial<TranscriptRecord> = {}): TranscriptRecord => ({ id: 'transcript_260101_120000_aaaa', name: 'Meeting', date: '2026-01-01', participants: [personA], transcript: 'Text', taskSuggestions: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', pinned: false, archived: false, ...patch } as TranscriptRecord)

async function both(record: TranscriptRecord, drafts: Record<string, unknown>, options: Options = {}, overrides?: Overrides, previous?: TranscriptRecord) {
  const before = emptyCapture()
  const after = emptyCapture()
  const callbacks = (capture: GoldenCapture) => ({ onPersisted: () => capture.other.push('persisted'), onFailed: () => capture.other.push('failed'), previous })
  before.result = await oldTranscriptDraftSave(harness(before, record, drafts, options), record, overrides, callbacks(before))
  const ctx = harness(after, record, drafts, options)
  const call: KindSaveCall<'transcript'> = { ...callbacks(after), overrides }
  after.result = await runKindSave(specFor(ctx), record, saveContext(ctx), call)
  await flush()
  return { before, after }
}

describe('transcript: old and new write the same bytes', () => {
  it.each<[string, Partial<TranscriptRecord>, Record<string, unknown>]>([
    ['no drafts', {}, {}],
    ['name', {}, { name: 'New' }],
    ['date', {}, { date: '2026-02-02' }],
    ['project picked', {}, { projectId }],
    ['project cleared', { projectId }, { projectId: '' }],
    ['task picked', {}, { taskId }],
    ['task cleared', { taskId }, { taskId: '' }],
    ['participants set', {}, { participants: [personA, personA] }],
    ['participants emptied', {}, { participants: [] }],
    ['transcript text', {}, { transcript: 'Typed' }],
    ['suggestions as text', {}, { taskSuggestions: '- Do it\n- Do that' }],
    ['suggestions emptied', { taskSuggestions: [suggestion] as never }, { taskSuggestions: '' }],
    ['suggestions kept with no draft', { taskSuggestions: [suggestion] as never }, {}],
    ['segments kept with no call', { speechSegments: { rec1: 3 } }, {}],
    ['planted machine draft stays out', {}, { pinned: true }],
  ])('%s', async (_name, patch, drafts) => {
    const { before, after } = await both(base(patch), drafts)
    expectSameWrite(before, after)
    expect(after.writes).toHaveLength(1)
    expect(after.other).toEqual(['persisted'])
  })
  it.each<[string, Partial<TranscriptRecord>, Record<string, unknown>, Overrides]>([
    ['transcript beats the draft', {}, { transcript: 'Typed' }, { transcript: 'Spoken' }],
    ['empty transcript from a call is a value', {}, { transcript: 'Typed' }, { transcript: '' }],
    ['suggestions from a call', {}, { taskSuggestions: '- Typed' }, { taskSuggestions: [suggestion] as never }],
    ['segments from a call', { speechSegments: { rec1: 1 } }, {}, { speechSegments: { rec1: 2 } }],
    ['empty segments from a call keep the record', { speechSegments: { rec1: 1 } }, {}, { speechSegments: {} }],
    ['empty segments from a call on none stay out', {}, {}, { speechSegments: {} }],
    ['a call changes only what it names', {}, { name: 'Typed name' }, { transcript: 'Spoken' }],
  ])('overrides: %s', async (_name, patch, drafts, overrides) => {
    const { before, after } = await both(base(patch), drafts, {}, overrides)
    expectSameWrite(before, after)
    expect(after.writes).toHaveLength(1)
  })
  it('previous: a transcript just read, not loaded, updates with that base', async () => {
    const previous = base({ transcript: 'From file' })
    const { before, after } = await both(base(), {}, { loaded: false, persisted: true }, undefined, previous)
    expectSameWrite(before, after)
    expect(after.writes[0]?.previous).toEqual(previous)
  })
  it('a persisted transcript not loaded: dispatched, nothing written, the not-loaded error, onFailed', async () => {
    const { before, after } = await both(base(), {}, { loaded: false, persisted: true })
    expectSameWrite(before, after)
    expect(after.result).toBe(true)
    expect(after.writes).toHaveLength(0)
    expect(after.errors).toHaveLength(1)
    expect(after.other).toEqual(['failed'])
  })
  it('a new transcript not loaded and not persisted is created', async () => {
    const { before, after } = await both(base(), {}, { loaded: false })
    expectSameWrite(before, after)
    expect(after.writes[0]?.previous).toBeUndefined()
  })
  it.each<[string, Record<string, unknown>]>([['project', { projectId: 'typed' }], ['task', { taskId: 'typed' }], ['participants', { participants: ['typed'] }], ['picker', { participantInput: 'typed' }]])('invalid: %s', async (_name, drafts) => {
    const { before, after } = await both(base(), drafts)
    expectSameWrite(before, after)
    expect(after.result).toBe(false)
    expect(after.other).toEqual([])
  })
  it('closed vault: no callback', async () => { const { before, after } = await both(base(), {}, { ready: false }); expectSameWrite(before, after); expect(after.other).toEqual([]) })
  it('deleted here: refused, no callback', async () => {
    bindVaultDeletedLocally(goldenVaultId, () => true)
    const { before, after } = await both(base(), { name: 'x' })
    expectSameWrite(before, after); expect(after.result).toBe(false); expect(after.other).toEqual([]); expect(after.writes).toHaveLength(0)
  })
  it.each<[string, NonNullable<Fail>]>([
    ['a failed report', () => failedReport('write failed', {}, { kind: 'task', objectId: 'x' })],
    ['a rejected write', () => Promise.reject(new Error('disk gone'))],
  ])('%s: error then onFailed', async (_name, fail) => {
    const { before, after } = await both(base(), { name: 'x' }, { fail })
    expectSameWrite(before, after); expect(after.result).toBe(true); expect(after.errors).toHaveLength(1); expect(after.other).toEqual(['failed'])
  })
  it('written follows the callback', async () => {
    const after = emptyCapture()
    const ctx = harness(after, base(), {})
    const dispatch = await dispatchKindSave(specFor(ctx), base(), saveContext(ctx), { onPersisted: () => after.other.push('persisted') })
    expect(await dispatch.written).toBe(true)
    expect(after.other).toEqual(['persisted'])
  })
  it('the field list, and what stays after a save', () => {
    expect(kindSaveFields('transcript')).toEqual(expected)
    expect(kindSaveFields('transcript').filter((field) => field.keepDraftAfterSave).map((field) => field.key)).toEqual(['transcript', 'taskSuggestions'])
  })
})
