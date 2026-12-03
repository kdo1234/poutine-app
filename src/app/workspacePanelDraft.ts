import type { EditorStateArg, EditorStates, RecordForPanel } from './objectStateHelperDeps'
import { mechanicalWriteDraftField } from '../domain/draftFirst'
import { isObjectKind } from '../domain/objectKindConfig'
import { kindDirectDraftSave } from '../domain/objectListConfig'
import { isPromiseLike } from '../domain/unknownText'
import { freeTextFieldKeys, objectSchemas } from '../domain/objectSchemas'
import { baseDraftFieldsFromSaveFields, saveFieldsOfKind } from '../domain/kindDraftFields'
import type { PersonRecord, ProjectRecord, ObjectKind, WorkspaceObject } from '../domain/types'
import type { ObjectEditorState, WorkspacePanel } from './types'
import type { ObjectAutosaveMode } from './useObjectDraft'
import { objectKindForPanel, objectPanelObjectId, type ObjectWorkspacePanel } from '../platform/objectPanelIdentity'
import { draftTouched } from '../domain/draftFirst'
import { openedDraftRecord } from './openedDrafts'
import { draftFieldValuesEqual } from './objectEditHistory'
import { kindFieldProblems, kindFormDraft, type FieldProblem } from './objectFormModel'
import { createBlankObjectRecord } from '../domain/objectCreation'

export interface StateForWorkspacePanelDeps {
  editorStates: EditorStates
  /** What the kind's editor state takes for this id: its `panelArg` hook, else the loaded or a blank record. */
  panelArg: <K extends ObjectKind>(kind: K, id: string) => EditorStateArg<K>
  /** The panel's draft reader and whether the object is on disk: an untouched draft isn't dirty (S2). */
  draftField: (id: string, key: string, fallback: unknown) => unknown
  isWorkspaceObjectPersisted: (objectId: string) => boolean
}

function stateForObjectPanel<K extends ObjectKind>(kind: K, objectId: string, d: StateForWorkspacePanelDeps): ObjectEditorState {
  return d.editorStates[kind](d.panelArg(kind, objectId))
}

export function stateForWorkspacePanel(panel: WorkspacePanel, d: StateForWorkspacePanelDeps): ObjectEditorState {
  const objectId = objectPanelObjectId(panel)
  const kind = objectKindForPanel(panel)
  if (objectId === null || !kind) return { dirty: false, valid: false }
  const state = stateForObjectPanel(kind, objectId, d)
  const opened = isObjectKind(panel.type) && !d.isWorkspaceObjectPersisted(objectId) ? openedDraftRecord(panel.type, objectId) : undefined
  // S2: an untouched draft isn't dirty, however blank it is, so nothing saves it or asks about it.
  return opened && isObjectKind(panel.type) && !draftTouched(panel.type, opened, d.draftField) ? { ...state, dirty: false } : state
}

export interface WorkspacePanelAutosaveDeps {
  draftFieldsByKey: Record<string, Record<string, unknown> | undefined>
  recordForPanel?: RecordForPanel
  panelPersonName: (panel: Extract<WorkspacePanel, { type: 'person' }>) => string
  panelProjectName: (panel: Extract<WorkspacePanel, { type: 'project' }>) => string
  personReferenceLabel?: (id: string) => string
  /** Loaded people and projects: only the open panel's own object is looked up here. */
  projectRecords?: ProjectRecord[]
  personRecords?: PersonRecord[]
  /** The loaded record of a schema panel (every kind without a custom draft shape). */
  loadedRecord?: (kind: ObjectKind, objectId: string) => WorkspaceObject | undefined
}

const freeTextDraftFieldsCache = new Map<ObjectKind, ReadonlySet<string>>()

/** Free-text draft fields for an object panel, derived from the kind's schema (see `freeTextFieldKeys`). */
function freeTextDraftFieldsForPanelType(type: WorkspacePanel['type']): ReadonlySet<string> | undefined {
  if (!isObjectKind(type)) return undefined
  let fields = freeTextDraftFieldsCache.get(type)
  if (!fields) {
    fields = new Set([
      ...freeTextFieldKeys(objectSchemas[type]),
      ...saveFieldsOfKind(type).filter((field) => field.draftCodec === 'suggestionText').map((field) => field.key),
    ])
    freeTextDraftFieldsCache.set(type, fields)
  }
  return fields
}

/** Not a field of the object: `mechanicalWrite` only says how the draft's last change was made. */
const transientDraftFields = new Set([
  mechanicalWriteDraftField,
  'assigneeInput',
  'participantInput',
  'peopleInput',
  'projectInput',
  'taskInput',
  'transcriptInput',
])

export function isTransientDraftField(field: string) {
  return transientDraftFields.has(field) || field.endsWith('Input')
}

/**
 * Whether a panel shows a new object the vault does not hold yet — a "New project" panel's
 * provisional project, drafted and never saved — whose draft a restored session could not
 * bring back (`persistableTabLayout` leaves its tab out of the saved session).
 */
export function isUnsavedDraftObjectPanel(panel: WorkspacePanel, deps: {
  isPersisted: (objectId: string) => boolean
  /**
   * Whether the vault's persisted object ids are known (the read model listed them). While
   * unknown (the read model is down) no object counts as unsaved: an existing object's tab with
   * open drafts is kept, never dropped from the session on an unknown answer.
   */
  persistenceKnown: boolean
  writeInFlight: (objectId: string) => boolean
  draftFieldsByKey: Readonly<Record<string, unknown>>
}): boolean {
  const objectId = objectPanelObjectId(panel)
  if (!objectId || !deps.persistenceKnown || deps.isPersisted(objectId) || deps.writeInFlight(objectId)) return false
  return deps.draftFieldsByKey[objectId] !== undefined
}

/**
 * NF4: whether an unsaved note's draft may be written by autosave, a close or save-all. A new
 * note nobody typed into (an empty or blank body, whatever references it was opened with) is
 * untouched and is never written, so an abandoned "New note" leaves no file. The explicit Save
 * still writes it.
 */
export function unsavedNoteAutosaveReady(draft: Readonly<Record<string, unknown>> | undefined): boolean {
  const body = draft?.body
  return typeof body === 'string' && body.trim() !== ''
}

/** A panel's drafts are keyed by its object's id (APP-2). */
export function autosaveDraftKeyForWorkspacePanel(panel: WorkspacePanel, _deps: Pick<WorkspacePanelAutosaveDeps, 'panelPersonName' | 'panelProjectName'>) {
  return objectPanelObjectId(panel) ?? ''
}

/** The record a panel's draft starts from. A kind with no entry: the loaded record. */
type PanelBaseRecord = (objectId: string | null, panel: WorkspacePanel, deps: WorkspacePanelAutosaveDeps) => object | undefined

const panelBaseRecord: ReadonlyMap<ObjectKind, PanelBaseRecord> = new Map<ObjectKind, PanelBaseRecord>([
  ['task', (id, _panel, deps) => (id ? deps.recordForPanel?.('task', id) : undefined)],
  ['note', (id, _panel, deps) => (id ? deps.recordForPanel?.('note', id) : undefined)],
  ['transcript', (id, _panel, deps) => (id ? deps.recordForPanel?.('transcript', id) : undefined)],
  ['paper', (id, _panel, deps) => (id ? deps.recordForPanel?.('paper', id) : undefined)],
  ['person', (id, _panel, deps) => {
    // By id only: a same-name person is never this panel's person. Not loaded: the blank base.
    const person = id ? deps.personRecords?.find((record) => record.id === id) : undefined
    return person ?? { firstName: '', lastName: '', favorite: false }
  }],
  ['project', (id, panel, deps) => {
    const project = id ? deps.projectRecords?.find((record) => record.id === id) : undefined
    if (project) return project
    const label = deps.panelProjectName(panel as Extract<WorkspacePanel, { type: 'project' }>)
    return { name: label === (id ?? '') ? '' : label, description: '', favorite: false, members: [] }
  }],
])

export function baseDraftFieldsForPanel(panel: WorkspacePanel, deps: WorkspacePanelAutosaveDeps): Record<string, unknown> {
  if (!isObjectKind(panel.type)) return {}
  const objectId = objectPanelObjectId(panel)
  const lookup = panelBaseRecord.get(panel.type)
  const record = lookup ? lookup(objectId, panel, deps) : objectId ? deps.loadedRecord?.(panel.type, objectId) : undefined
  return baseDraftFieldsFromSaveFields(saveFieldsOfKind(panel.type), record)
}

/**
 * The fields that keep a panel's draft from saving (SAVE-VALID), from its record with its draft: what a refused
 * save names and the panel outlines. Empty for a panel that is not an object's.
 */
export function panelFieldProblems(panel: WorkspacePanel, deps: WorkspacePanelAutosaveDeps): FieldProblem[] {
  const objectId = objectPanelObjectId(panel)
  if (!isObjectKind(panel.type) || !objectId) return []
  const lookup = panelBaseRecord.get(panel.type)
  const loaded = lookup ? lookup(objectId, panel, deps) : deps.loadedRecord?.(panel.type, objectId)
  const record = { ...createBlankObjectRecord(panel.type, {}), ...loaded, id: objectId }
  const draft = deps.draftFieldsByKey[objectId] ?? {}
  const draftField = (_id: string, field: string, fallback: unknown) => (Object.hasOwn(draft, field) ? draft[field] : fallback)
  return kindFieldProblems(panel.type, record, kindFormDraft(panel.type, record, draftField))
}

/** The key a panel's touched fields and save attempts are kept under (`<kind>:<id>`), or '' for a panel that is not an object's. */
export function panelFieldStateKey(panel: WorkspacePanel): string {
  const objectId = objectPanelObjectId(panel)
  return isObjectKind(panel.type) && objectId ? `${panel.type}:${objectId}` : ''
}

export function autosaveModeForWorkspacePanel(panel: WorkspacePanel, deps: WorkspacePanelAutosaveDeps): ObjectAutosaveMode {
  const key = autosaveDraftKeyForWorkspacePanel(panel, deps)
  if (!key) return 'none'
  const draft = deps.draftFieldsByKey[key]
  if (!draft) return 'debounced'
  const freeTextFields = freeTextDraftFieldsForPanelType(panel.type)
  if (!freeTextFields) return 'immediate'
  const base = baseDraftFieldsForPanel(panel, deps)
  const changedFields = Object.entries(draft)
    .filter(([field]) => !isTransientDraftField(field))
    .filter(([field, value]) => !draftFieldValuesEqual(value, base[field]))
    .map(([field]) => field)
  return changedFields.some((field) => !freeTextFields.has(field)) ? 'immediate' : 'debounced'
}

export function autosaveSignatureForWorkspacePanel(panel: WorkspacePanel, deps: WorkspacePanelAutosaveDeps) {
  const key = autosaveDraftKeyForWorkspacePanel(panel, deps)
  return JSON.stringify(deps.draftFieldsByKey[key] ?? {})
}

export function hasAutosaveDraftChangesForWorkspacePanel(panel: WorkspacePanel, deps: WorkspacePanelAutosaveDeps) {
  const key = autosaveDraftKeyForWorkspacePanel(panel, deps)
  if (!key) return false
  const draft = deps.draftFieldsByKey[key]
  if (!draft) return false
  const base = baseDraftFieldsForPanel(panel, deps)
  return Object.entries(draft)
    .filter(([field]) => !isTransientDraftField(field))
    .some(([field, value]) => !draftFieldValuesEqual(value, base[field]))
}

export interface SaveWorkspacePanelDraftDeps {
  recordForPanel: RecordForPanel
  /** A kind's bound `save` (kindActions[kind].save): it resolves once the save is dispatched to the write coordinator. */
  save: <K extends Exclude<DirectSaveObjectPanel['type'], 'transcript'>>(kind: K, arg: EditorStateArg<K>) => unknown
  /** The person panel's route: resolves to the saved panel id once the save is dispatched, false when it is refused. */
  personPanelRoute: (personId: string, panel: unknown, draftField: PanelDraftField) => WorkspacePanelDraftSaveResult
  /** The project panel's route (src/app/orchestrators/projectOrchestrators.ts). */
  projectPanelRoute: (projectId: string, panel: unknown, draftField: PanelDraftField) => WorkspacePanelDraftSaveResult
  /** Bound save-by-id (transcript): it reads the drafts once, now. */
  saveById: (id: string) => unknown
  draftField: (id: string, key: string, fallback: unknown) => unknown
  draftFieldsByKeyRef?: { current: Record<string, Record<string, unknown> | undefined> }
  // Unused reservation slots for future per-kind saves.
  personRecords?: PersonRecord[]
  /** The loaded record of an object panel whose kind saves through its
   *  orchestrator's draftSave (every kind without a direct save below). */
  loadedRecord?: (kind: ObjectKind, objectId: string) => WorkspaceObject | undefined
  /** The kind's draftSave (crud save): merges the panel's drafts into the record and writes it. */
  saveLoadedRecord?: (kind: ObjectKind, record: WorkspaceObject) => unknown
}

/**
 * What a panel draft save returns: the saved panel id when the save gives the object a
 * new one (a person saved under its minted id), else undefined — or a promise of it that
 * resolves once the save is dispatched to the write coordinator (event-time saves resolve
 * through the read-model client first). A flush awaits the promise before flushing writes.
 */
export type WorkspacePanelDraftSaveResult = string | undefined | Promise<string | undefined>

/**
 * A save's outcome as a panel save result, with the saved panel id `savedId` reads from it.
 * A save refused at dispatch (it returned or resolved false: an invalid draft, a closed
 * vault, an object deleted here) rejects, so a close keeps the panel and its draft open
 * instead of taking the edit as written and discarding it (W6a, STORE-4).
 */
export function settledSaveResult(result: unknown, savedId: (value: unknown) => string | undefined): WorkspacePanelDraftSaveResult {
  const settle = (value: unknown) => {
    if (value === false) throw new Error('The save was refused.')
    return savedId(value)
  }
  if (isPromiseLike(result)) return (async () => {
    return settle(await Promise.resolve(result))
  })()
  return result === false ? Promise.reject(new Error('The save was refused.')) : savedId(result)
}

/** A save that re-keys nothing: a promise keeps its settling (not its value), a sync value is dropped. */
export function dispatchedSaveResult(result: unknown): WorkspacePanelDraftSaveResult {
  return settledSaveResult(result, () => undefined)
}

type DirectSaveObjectPanel = Extract<ObjectWorkspacePanel, { type: 'task' | 'note' | 'transcript' | 'paper' | 'source' }>

type DirectSaveById = (objectId: string, panel: WorkspacePanel, d: SaveWorkspacePanelDraftDeps) => unknown

/** Saves by id. One key is not a per-kind branch. The other direct saves read `[list] directDraftSave`. */
const saveByIdDirect = new Map<ObjectKind, DirectSaveById>([
  ['transcript', (objectId, _panel, d) => d.saveById(objectId)],
])

function isDirectSaveObjectPanel(panel: WorkspacePanel): panel is DirectSaveObjectPanel {
  return isObjectKind(panel.type) && (saveByIdDirect.has(panel.type) || kindDirectDraftSave(panel.type))
}

/**
 * Autosave for every kind whose panel saves through its orchestrator's
 * draftSave (generic schema panels and the lazily loading custom panels:
 * team, card, schedule, report, attachment, study, learnday,
 * learnpack, and any kind the generator adds). KIND-1/KIND-2: no kind list.
 * Only a record already loaded in memory is saved: the panel publishes its
 * lazily loaded object, while a read-model row lacks fields the list does not
 * show (team members, schedule prompts, report bodies) and would
 * drop them. The kind's draftSave merges the panel's drafts into it.
 */
function saveLoadedRecordDraft(kind: ObjectKind, objectId: string, d: SaveWorkspacePanelDraftDeps): unknown {
  const record = d.loadedRecord?.(kind, objectId) ?? openedDraftRecord(kind, objectId)
  return record ? d.saveLoadedRecord?.(kind, record) : undefined
}

type PanelDraftField = (objectKey: string, field: string, fallback: unknown) => unknown

/**
 * The custom panels saved by name through a rename (declared `namedDraftSave`): a person
 * from its name drafts, a project from its name draft, both keyed by id (APP-2). They return
 * the saved panel id when the save gives the object a new one.
 */
type NamedDraftSave = (objectId: string, panel: WorkspacePanel, d: SaveWorkspacePanelDraftDeps, draftField: PanelDraftField) => WorkspacePanelDraftSaveResult

const namedDraftSaveByKind: ReadonlyMap<ObjectKind, NamedDraftSave> = new Map<ObjectKind, NamedDraftSave>([
  ['person', (personId, panel, d, draftField) => d.personPanelRoute(personId, panel, draftField)],
  ['project', (projectId, panel, d, draftField) => d.projectPanelRoute(projectId, panel, draftField)],
])

export function saveWorkspacePanelDraft(panel: WorkspacePanel, d: SaveWorkspacePanelDraftDeps): WorkspacePanelDraftSaveResult {
  const draftField = (objectKey: string, field: string, fallback: unknown) => {
    const draftValue = d.draftFieldsByKeyRef?.current[objectKey]?.[field]
    return draftValue !== undefined ? draftValue : d.draftField(objectKey, field, fallback)
  }
  const objectId = objectPanelObjectId(panel)
  if (objectId !== null && isDirectSaveObjectPanel(panel)) {
    const byId = saveByIdDirect.get(panel.type)
    if (byId) return dispatchedSaveResult(byId(objectId, panel, d))
    const kind = panel.type as Exclude<DirectSaveObjectPanel['type'], 'transcript'>
    return dispatchedSaveResult(d.save(kind, d.recordForPanel(kind, objectId)))
  }
  const namedSave = isObjectKind(panel.type) ? namedDraftSaveByKind.get(panel.type) : undefined
  if (namedSave) return namedSave(objectId ?? '', panel, d, draftField)
  if (objectId && isObjectKind(panel.type)) return dispatchedSaveResult(saveLoadedRecordDraft(panel.type, objectId, d))
  return undefined
}
