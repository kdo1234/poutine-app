import { defaultSaveOf } from '../../test/kindSaveHarness'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { taskEditorDraftFromField } from '../appHelpers'
import { makeEmptyObjectMutationReport, type SaveObjectRequest } from '../objectMutationCoordinator'
import { objectReferenceResolutionFor } from '../objectReferenceResolution'
import { applyProjectDraftToRecord } from '../projectSaveModel'
import { transcriptSaveHooks } from '../kindHooks/transcript.save'
import { runKindSave } from './kindSave'
import { assembleKindSaveSpec } from './kindSaveSpec'
import { isTransientDraftField } from '../workspacePanelDraft'
import { type CardOrchestratorContext } from './cardOrchestrators'
import { makeNoteOrchestrators, type NoteOrchestratorContext } from './noteOrchestrators'
import { makePaperOrchestrators, type PaperOrchestratorContext } from './paperOrchestrators'
import { makeRenamePerson, type RenamePersonContext } from './personOrchestrators'
import { type RoutineOrchestratorContext } from './routineOrchestrators'
import { type ReportOrchestratorContext } from './reportOrchestrators'
import { makeSchemaKindOrchestrators } from './schemaKindOrchestrators'
import { type SourceOrchestratorContext } from './sourceOrchestrators'
import { objectKinds } from '../../domain/objectKindConfig'
import { schemaKindDraftFieldKeys } from '../../domain/objectCreation'
import { cardEditorState, noteEditorState, paperEditorState, personEditorState, projectEditorState, reportEditorState, routineEditorState, schemaKindEditorState, sourceEditorState, taskEditorState, transcriptEditorState } from '../../domain/objectEditorState'
import { objectSchemas } from '../../domain/objectSchemas'
import type { ObjectEditorState } from '../types'
import type { ObjectKind, ObjectKindRecordMap, ProjectRecord } from '../../domain/types'
import { noteRecordFixture, paperRecordFixture, personRecordFixture, projectRecordFixture, recordFixture, sourceRecordFixture, taskRecordFixture, transcriptRecordFixture } from '../../test/recordFixtures'
import { testReadModelReader } from '../../test/readModelTestClient'
import { unavailableReferenceResolution } from '../../test/referenceResolutionFixtures'

/**
 * The dirty guard: every field a kind's real save reads from its drafts must make the editor
 * state dirty on its own, or autosave, save-all and save-before-close skip an edit to only that
 * field. The fields come from running the save with a reader that records them, so a save that
 * starts reading a new field fails here until the case names a changed value for it.
 */
type DraftReader = <T>(key: string, field: string, fallback: T) => T
type Saved = Record<string, unknown>
type KindCase = {
  kind: ObjectKind
  /** A value differing from the record's, for each field the save reads from a draft. */
  changes: Record<string, unknown>
  /** Saved from a draft but no edit: live speech drafts it beside `transcript`, whose draft is dirty, and saves it directly. */
  bookkeeping?: readonly string[]
  /** Runs the real save and answers what it writes. */
  save: (draftField: DraftReader) => Promise<unknown>
  editorState: (draftField: DraftReader) => ObjectEditorState
}

const validState = () => ({ dirty: false, valid: true })

function writes() {
  const saved: SaveObjectRequest[] = []
  const saveObjectMutation = vi.fn(async (request: SaveObjectRequest) => { saved.push(request); return makeEmptyObjectMutationReport() })
  const written = () => saved[0]?.object
  return { saveObjectMutation, written }
}

// Done, so a completedAt draft is kept by the save (any other status clears it).
const task = taskRecordFixture({ id: 'task_guard', name: 'Task', status: 'done', completedAt: '2026-01-02', urgent: false, assignees: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })
const taskCase: KindCase = {
  kind: 'task',
  changes: { name: 'Changed', status: 'skipped', assignees: ['person_guard'], assigneeTeams: ['team_guard'], tags: ['garden'], dueDate: '2026-02-03', urgent: true, projectId: 'project_guard', parentTaskId: 'task_parent', transcriptId: 'transcript_guard', completedAt: '2026-02-04', recurrence: 'weekly:mon' },
  save: (draftField) => realTaskSave(draftField),
  editorState: (draftField) => taskEditorState(task, { taskRecords: [task], references: unavailableReferenceResolution(), objectFieldDrafts: {}, taskEditorDraft: (record) => taskEditorDraftFromField(record, draftField as never), draftField: draftField as never }),
}

const note = noteRecordFixture({ id: 'note_guard', body: 'Body' })
const noteCase: KindCase = {
  kind: 'note',
  changes: { body: 'Changed', taskId: 'task_guard', projectId: 'project_guard', transcriptId: 'transcript_guard', people: ['person_guard'], tags: ['garden'] },
  bookkeeping: ['sourceId', 'sourceQuoteText', 'sourcePaperId'],
  save: async (draftField) => {
    const { saveObjectMutation, written } = writes()
    const ctx = { workspaceReady: true, noteRecords: [note], readModel: testReadModelReader(null), draftField, saveObjectMutation, showAppError: vi.fn(), editorStatesFor: () => ({ editorStates: { note: validState } }), nextNoteSequenceForTask: () => 0, pendingSingleReferenceTargets: { take: () => undefined } } as unknown as NoteOrchestratorContext
    await makeNoteOrchestrators(ctx).noteSave(note)
    return written()
  },
  editorState: (draftField) => noteEditorState(note, { noteRecords: [note], draftField }),
}

const card = recordFixture('card', { id: 'card_guard', front: 'Q', back: 'A', dueDate: '2026-01-01', suspended: false })
const cardCase: KindCase = {
  kind: 'card',
  changes: { front: 'Changed', back: 'Changed', dueDate: '2026-02-03', suspended: true, tags: ['garden'], sourceAnchor: 'section 2', buriedUntil: '2026-02-04' },
  bookkeeping: ['sourceId', 'cardType', 'learnRef'],
  save: async (draftField) => {
    const { saveObjectMutation, written } = writes()
    const ctx = { workspaceReady: true, cardRecords: [card], draftField, saveObjectMutation, showAppError: vi.fn(), cardEditorState: validState } as unknown as CardOrchestratorContext
    defaultSaveOf('card', ctx)(card)
    return written()
  },
  editorState: (draftField) => cardEditorState(card, { cardRecords: [card], draftField }),
}

const routine = recordFixture('routine', { id: 'routine_guard', name: 'Routine', cron: '0 5 * * *', enabled: false })
const report = recordFixture('report', { id: 'report_guard', title: 'Report', body: 'Body' })
function routineContext(draftField: DraftReader, saveObjectMutation: unknown) {
  return { workspaceReady: true, routineRecords: [routine], draftField, saveObjectMutation, showAppError: vi.fn(), routineEditorState: validState } as unknown as RoutineOrchestratorContext
}
function reportContext(draftField: DraftReader, saveObjectMutation: unknown) {
  return { workspaceReady: true, reportRecords: [report], draftField, saveObjectMutation, showAppError: vi.fn(), reportEditorState: validState } as unknown as ReportOrchestratorContext
}
const routineCase: KindCase = {
  kind: 'routine',
  changes: { name: 'Changed', cron: '0 6 * * *', enabled: true, actionType: 'tool-call', prompt: 'Changed', modelProvider: 'anthropic', model: 'model-guard', modelBaseUrl: 'http://models.example', runsOnDeviceId: 'device_guard', writeApproval: 'ask', missedRun: 'skip', reads: ['tasks'], runRequestedAt: '2026-02-03T04:05:06.000Z' },
  save: async (draftField) => {
    const { saveObjectMutation, written } = writes()
    defaultSaveOf('routine', routineContext(draftField, saveObjectMutation))(routine)
    return written()
  },
  editorState: (draftField) => routineEditorState(routine, { routineRecords: [routine], draftField }),
}
const reportCase: KindCase = {
  kind: 'report',
  changes: { title: 'Changed' },
  save: async (draftField) => {
    const { saveObjectMutation, written } = writes()
    defaultSaveOf('report', reportContext(draftField, saveObjectMutation))(report)
    return written()
  },
  editorState: (draftField) => reportEditorState(report, { reportRecords: [report], draftField }),
}

const source = sourceRecordFixture({ id: 'source_guard', name: 'Source', uri: 'https://example.com/a', mediaType: 'web' })
const sourceCase: KindCase = {
  kind: 'source',
  changes: { name: 'Changed', mediaType: 'pdf', uri: 'https://example.com/b', projectId: 'project_guard', canonicalUri: 'https://example.com/c', taskId: 'task_guard', people: ['person_guard'] },
  save: async (draftField) => {
    const { saveObjectMutation, written } = writes()
    const ctx = { workspaceReady: true, sourceRecords: [source], readModel: testReadModelReader(null), draftField, saveObjectMutation, showAppError: vi.fn(), editorStatesFor: () => ({ editorStates: { source: validState } }) } as unknown as SourceOrchestratorContext
    await defaultSaveOf('source', ctx)(source)
    return written()
  },
  editorState: (draftField) => sourceEditorState(source, { sourceRecords: [source], draftField }),
}

const paper = paperRecordFixture({ id: 'paper_guard', name: 'Paper', date: '2026-01-01', rows: [] })
const paperCase: KindCase = {
  kind: 'paper',
  changes: { name: 'Changed', date: '2026-02-03', projectId: 'project_guard', layout: 'freeform' },
  save: async (draftField) => {
    const { saveObjectMutation, written } = writes()
    const ctx = { workspaceReady: true, paperRecords: [paper], readModel: testReadModelReader(null), draftField, saveManyObjectMutations: async (request: { mutations: SaveObjectRequest[] }) => saveObjectMutation(request.mutations[0] as SaveObjectRequest), showAppError: vi.fn(), editorStatesFor: () => ({ editorStates: { paper: validState } }) } as unknown as PaperOrchestratorContext
    await makePaperOrchestrators(ctx).paperSave(paper)
    return written()
  },
  editorState: (draftField) => paperEditorState(paper, { paperRecords: [paper], draftField }),
}

const transcript = transcriptRecordFixture({ id: 'transcript_guard', name: 'Transcript', date: '2026-01-01', transcript: 'Text', participants: [] })
const transcriptCase: KindCase = {
  kind: 'transcript',
  changes: { name: 'Changed', date: '2026-02-03', projectId: 'project_guard', taskId: 'task_guard', participants: ['person_guard'], transcript: 'Changed', taskSuggestions: '- title: Changed' },
  save: async (draftField) => {
    const { saveObjectMutation, written } = writes()
    const spec = assembleKindSaveSpec('transcript', transcriptSaveHooks, {
      readModel: testReadModelReader(null),
      draftField,
      editorStatesFor: () => ({ editorStates: { transcript: () => ({ dirty: true, valid: true }) } }),
      isWorkspaceObjectPersisted: () => false,
    }, { records: [transcript], draftField })
    await runKindSave(spec, transcript, { workspaceReady: true, sessionVaultId: undefined, records: [transcript], draftField, saveObjectMutation, showAppError: vi.fn() })
    return written()
  },
  editorState: (draftField) => transcriptEditorState(transcript, {
    transcriptRecords: [transcript],
    draftField,
    transcriptProjectDraftValue: (record) => draftField(record.id, 'projectId', record.projectId ?? ''),
    transcriptTaskDraftValue: (record) => draftField(record.id, 'taskId', record.taskId ?? ''),
  }),
}

const person = personRecordFixture({ id: 'person_guard', firstName: 'Alex', lastName: 'Kim', favorite: false })
const personCase: KindCase = {
  kind: 'person',
  changes: { firstName: 'Al', lastName: 'Alexandra', favorite: true },
  save: async (draftField) => {
    const { saveObjectMutation, written } = writes()
    const ctx = { workspaceReady: true, personRecords: [person], draftField, setObjectSaveErrors: vi.fn(), clearObjectEditorState: vi.fn(), clearDraft: vi.fn(), saveManyObjectMutations: async (request: { mutations: SaveObjectRequest[] }) => saveObjectMutation(request.mutations[0] as SaveObjectRequest), showAppError: vi.fn(), vaultId: '', pendingPeopleArrayPersonTargets: { take: () => undefined }, pendingSingleReferenceTargets: { take: () => undefined } } as unknown as RenamePersonContext
    const firstName = draftField<string | undefined>(person.id, 'firstName', undefined)
    const lastName = draftField<string | undefined>(person.id, 'lastName', undefined)
    await makeRenamePerson(ctx)({ personId: person.id, ...(firstName === undefined ? {} : { firstName }), ...(lastName === undefined ? {} : { lastName }) })
    return written()
  },
  editorState: (draftField) => personEditorState(person.id, { personRecords: [person], draftField }),
}

const project = projectRecordFixture({ id: 'project_guard', name: 'Project', favorite: false, members: [] })
const projectParticipants = (draftField: DraftReader) => (key: string, record?: ProjectRecord) => draftField<string[]>(key, 'members', record?.members ?? [])
const projectCase: KindCase = {
  kind: 'project',
  changes: { name: 'Changed', description: 'Changed', favorite: true, ownerId: 'person_guard', parentProjectId: 'project_parent', members: ['person_guard'] },
  save: async (draftField) => applyProjectDraftToRecord(
    { existingProject: project, projectId: project.id, currentName: project.name, nextName: draftField(project.id, 'name', project.name), draftKey: project.id, now: '2026-02-03T00:00:00.000Z' },
    { draftField, references: objectReferenceResolutionFor(null), projectNameAvailability: () => 'available', projectParticipantIdsFor: projectParticipants(draftField) },
  ),
  editorState: (draftField) => projectEditorState(project.id, { projectRecords: [project], references: unavailableReferenceResolution(), projectNameAvailability: () => 'available', draftField, projectParticipantIdsFor: projectParticipants(draftField) }),
}

/** A value differing from `current` for a schema field, by the field's type. */
function changedSchemaValue(kind: ObjectKind, key: string, current: unknown): unknown {
  const field = objectSchemas[kind].fields.find((entry) => entry.key === key)
  if (field?.enumValues?.length) return field.enumValues.find((value) => value !== current) ?? 'changed'
  if (field?.type === 'boolean') return current !== true
  if (field?.type === 'number') return Number(current ?? 0) + 1
  if (field?.type === 'string[]' || field?.type === 'id[]') return field.references ? [`${field.references}_changed`] : ['changed']
  if (field?.type === 'id' && field.references) return `${field.references}_changed`
  return 'changed'
}

function schemaKindCase<K extends ObjectKind>(kind: K): KindCase {
  // The display field holds text: a blank one makes the save refuse.
  const record = recordFixture(kind, { [objectSchemas[kind].displayField]: 'Shown' } as Partial<ObjectKindRecordMap[K]>)
  const fields = record as unknown as Saved
  return {
    kind,
    changes: Object.fromEntries(schemaKindDraftFieldKeys(kind).map((key) => [key, changedSchemaValue(kind, key, fields[key])])),
    save: async (draftField) => {
      const { saveObjectMutation, written } = writes()
      const ctx = { workspaceReady: true, records: [record], draftField: draftField as never, patchDrafts: vi.fn(), saveObjectMutation, showAppError: vi.fn(), openPanel: vi.fn() }
      makeSchemaKindOrchestrators(kind, ctx).draftSave(record)
      return written()
    },
    editorState: (draftField) => schemaKindEditorState(kind, record, [record], draftField),
  }
}

const handWritten = [taskCase, noteCase, cardCase, routineCase, reportCase, sourceCase, paperCase, transcriptCase, personCase, projectCase]
const cases = [...handWritten, ...objectKinds.filter((kind) => !handWritten.some((entry) => entry.kind === kind)).map(schemaKindCase)]

function readerOver(drafts: Saved, onRead?: (field: string) => void): DraftReader {
  return (_key, field, fallback) => {
    onRead?.(field)
    return field in drafts ? drafts[field] as typeof fallback : fallback
  }
}

/** What a save wrote, without its timestamp. */
function savedFields(saved: unknown): string {
  const { updatedAt: _updatedAt, ...fields } = (saved ?? {}) as Saved
  return JSON.stringify(Object.entries(fields).sort(([left], [right]) => left.localeCompare(right)))
}

describe('every field a kind saves from a draft counts as a change', () => {
  it('covers every object kind', () => {
    expect(cases.map((entry) => entry.kind).sort()).toEqual([...objectKinds].sort())
  })

  it.each(cases.map((entry) => [entry.kind, entry] as const))('%s: the case names every field its save reads', async (_kind, entry) => {
    const read = new Set<string>()
    await entry.save(readerOver({}, (field) => { if (!isTransientDraftField(field)) read.add(field) }))
    expect([...read].filter((field) => !(field in entry.changes) && !entry.bookkeeping?.includes(field)).sort()).toEqual([])
  })

  const fieldCases = cases.flatMap((entry) => Object.entries(entry.changes).map(([field, value]) => ({ kind: entry.kind, field, value, entry })))
  it.each(fieldCases)('$kind $field: an edit to only this field is saved and reads as dirty', async ({ field, value, entry }) => {
    const drafts = readerOver({ [field]: value })
    expect(savedFields(await entry.save(drafts))).not.toBe(savedFields(await entry.save(readerOver({}))))
    expect(entry.editorState(drafts).dirty).toBe(true)
  })

  it.each(cases.map((entry) => [entry.kind, entry] as const))('%s: untouched reads as clean', (_kind, entry) => {
    expect(entry.editorState(readerOver({})).dirty).toBe(false)
  })
})
// ---- The save contract (cards D1a to D1e): written by the run that moves a kind's save, and passing on the old body first. ----
type SaveContract = {
  kind: ObjectKind
  /** Never read from a draft: a planted draft changes nothing the save writes. */
  machine: readonly string[]
  /** User-written elsewhere (a chat tool's create, the contact component), never drafted. */
  notDrafted?: readonly string[]
  /** Fields a change to this field also moves, through a save transform. */
  linked?: Readonly<Record<string, readonly string[]>>
  /** What the file holds when an empty save writes nothing (person). */
  unchanged?: unknown
  /** The kind's real save, when its case's `save` isn't it. */
  save?: (draftField: DraftReader) => Promise<unknown>
}
const baseFields = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived'])
const realTaskSave = async (draftField: DraftReader) => {
  const { saveObjectMutation, written } = writes()
  const reader = draftField as (key: string, field: string, fallback: unknown) => unknown
  await defaultSaveOf('task', {
    workspaceReady: true, sessionVaultId: undefined, taskRecords: [task], readModel: testReadModelReader(null), draftField: reader, saveObjectMutation,
    showAppError: vi.fn(), vaultSettings: {}, editorStatesFor: () => ({ editorStates: { task: validState } }), taskEditorDraft: (record: typeof task) => taskEditorDraftFromField(record, reader as never),
    nextTaskSequenceForContext: () => 0, pendingSingleReferenceTargets: { take: () => null },
  } as never)(task)
  await new Promise((resolve) => setImmediate(resolve))
  return written()
}
const saveContracts: readonly SaveContract[] = [
  { kind: 'task', machine: ['sequence', 'sourceId', 'sourceQuoteText', 'sourceChatId', 'sourceChatMessageId', 'sourcePaperId', 'sourcePaperRowId', 'recurrenceSourceId', 'recurrenceSuccessorDate', 'statusBeforeCheck'], linked: { status: ['completedAt', 'statusBeforeCheck'], completedAt: ['status'], assignees: ['status'], assigneeTeams: ['status'] } },
  { kind: 'routine', machine: ['enabledAt'], linked: { enabled: ['enabledAt'] } },
  { kind: 'team', machine: [] },
  { kind: 'report', machine: ['body', 'routineId', 'generatedAt', 'status', 'trigger', 'occurrence', 'approvalNote', 'model', 'durationMs', 'reads'] },
  { kind: 'card', machine: ['intervalDays', 'repetitions', 'lastReviewedAt', 'lapses', 'fsrsStability', 'fsrsDifficulty', 'fsrsState', 'fsrsLastReview', 'reviewLog', 'lastWrongAnswer', 'lastWrongAt'], notDrafted: ['sourceId', 'cardType', 'learnRef'] },
  { kind: 'source', machine: ['byteSize', 'chatId', 'contentHash', 'originalFileName', 'mimeType', 'readableExtractor', 'readableExtractedAt', 'readableHtmlPath', 'readableMarkdownPath', 'readableText', 'extractionStatus', 'extractionReason', 'extractionExtractor', 'extractionExtractedAt', 'extractedTextPath', 'screenshotHash', 'screenshotPath', 'screenshotThumbPath', 'assetPath', 'pages', 'pageCount'] },
  { kind: 'note', machine: ['sequence', 'sourceChatId', 'sourceChatMessageId', 'sourcePaperRowId', 'mergedIds'], notDrafted: ['sourceId', 'sourceQuoteText', 'sourcePaperId'] },
  { kind: 'paper', machine: ['taskId', 'participants', 'rows'] },
  // saveOver (transcriptOrchestrators) carries the journal's drafted speechSegments as an override; this guard calls the spec, not saveOver.
  { kind: 'transcript', machine: ['speechSegments'] },
  { kind: 'person', unchanged: person, machine: ['emails', 'primaryEmail', 'phones', 'organization', 'jobTitle', 'mergedIds', 'external'] },
  { kind: 'project', machine: ['system'] },
]
const savedObject = (saved: unknown) => (saved ?? {}) as Saved
function movedFields(left: unknown, right: unknown) {
  const [a, b] = [savedObject(left), savedObject(right)]
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => key !== 'updatedAt' && JSON.stringify(a[key]) !== JSON.stringify(b[key]))
}
const contractCases = saveContracts.map((contract) => {
  const entry = cases.find((item) => item.kind === contract.kind) as KindCase
  return { contract, entry, save: contract.save ?? entry.save }
})

describe.each(contractCases)('save contract: $contract.kind', ({ contract, entry, save }) => {
  it('every schema field is drafted, machine or set elsewhere', () => {
    const named = new Set([...Object.keys(entry.changes), ...contract.machine, ...(contract.notDrafted ?? [])])
    expect(objectSchemas[contract.kind].fields.map((field) => field.key).filter((key) => !baseFields.has(key) && !named.has(key))).toEqual([])
  })
  it.each(Object.entries(entry.changes))('a draft of %s alone is saved, and moves nothing else', async (field, value) => {
    const moved = movedFields(await save(readerOver({ [field]: value })), (await save(readerOver({}))) ?? contract.unchanged)
    expect(moved).toContain(field)
    expect(moved.filter((key) => key !== field && !contract.linked?.[field]?.includes(key))).toEqual([])
  })
  it.each(contract.machine.filter((key) => objectSchemas[contract.kind].fields.some((field) => field.key === key)))('a planted draft of machine field %s changes nothing', async (key) => {
    expect(movedFields(await save(readerOver({ [key]: 'planted' })), await save(readerOver({})))).toEqual([])
  })
})
