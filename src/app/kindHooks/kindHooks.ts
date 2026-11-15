// The one table of kind hooks and the helpers that reach them. Which kind has which hook is data
// (kinds/*.kind.toml -> KindDeclaredHooks). Type imports only, and one value import: `trackPendingSave` (pendingSaves.ts, which imports only `asError`).
// ARCH: KIND-2 (hooks are reached by name and kind through here, never by a per-kind branch).
// Adding a hook (one commit, in the run that first needs it):
// 1. One row here: `{ layer, args, ctx, ret }`. Per-call data goes in `args`, never in `ctx` (p2 exception 5).
//    An app hook's `ctx` is `KindContext<K>`; nothing enforces that, so don't write anything else.
// 2. In scripts/generate-kinds.mjs, either CAPABILITIES (a hook the TOML's presence requires, with how to read
//    it) or OVERRIDES (a hook with a generic default, declared in `[code] hooks`). Never both.
// 3. With a default: write it in shared code. With a capability: the code is required, so write each kind's hook.
// 4. A kind's hook goes in src/app/kindHooks/<kind>.<layer>.ts ending in
//    `satisfies LayerHooks<'<layer>', '<kind>'>`, with a sibling <kind>.<layer>.test.ts. Its `<Kind>HookContext`
//    is exported from the app module. A kind that declares a save hook keeps it in <kind>.save.ts instead.
// 5. A proof in tests/kindHooks.proof.ts: exact parameters, not `any`.
// No `as unknown as`, no `any`, and no literal with two kind keys in a hook module.
import type { ReferenceChoice, ReferenceChoosingOptions } from '../referenceChoosingTypes'
import type { ObjectKind, ProjectRecord, TaskRecord, TranscriptRecord, SelectedObjectIds } from '../../domain/types'
import type { RelatedSectionRenderOptions } from '../contexts/PanelHelpersContextTypes'
import type { RelatedListFilterControl } from '../../domain/objectListConfig'
import type { RelatedListFilterState } from '../relatedListFilters'
import type { NaturalSearchSpec } from '../naturalSearchRowHelpers'
import type { BundledReadModelObjectListKind, ObjectListFiltersByKind } from '../../domain/objectListConfig'
import type { NoteListRow, ReadModelListRow } from '../../services/readModel/types'
import type { CalendarEntry, CalendarEntryOpener, CalendarFilters, CalendarIndexRowQueryInput, CalendarItemKind, DockListItem, DockListItemOverrides, WorkspaceOpenMode } from '../types'
import type { CalendarIndexRow } from '../../domain/calendarModel'
import type { DragEvent, ReactNode } from 'react'
import type { useObjectDragAndDrop } from '../useObjectDragAndDrop'
import type { ObjectPreviewRowMove } from '../../components/objectListRowMove'
import type { ReadModelListQuerySource } from '../readModelListRows'
import type { KindDeclaredHooks } from '../../domain/kindTypes.generated'
import type { DeleteOutcome } from '../objectRemove'
import type { ObjectMutationReport, SaveObjectRequest } from '../objectMutationCoordinator'
import type { ShowAppError } from '../../services/vaultFileErrorMessage'
import type { WorkspacePanelDraftSaveResult } from '../workspacePanelDraft'
import type { ObjectEditorState } from '../types'
import type { EditorStateArg, ObjectStateHelpersDeps, PanelArgContext } from '../objectStateHelperDeps'
import type { ReadModelView } from '../../services/readModel/client/types'
import type { ObjectReferenceResolution } from '../../domain/referenceResolution'
import type { KindContexts, KindExtras } from './kindContexts.generated'
import type { KindRecords } from '../../domain/workspaceObjects'
import type { DraftFieldRead } from '../../domain/kindDraftFields'
import type { OpenObjectKindPanel } from '../kindPanelOpeners'
import type { CreateOptions, CreateResult } from './kindCreators'
import type { KindCompanionBatch, KindPanelSaveDeps, KindRecord, KindWriter, SaveContext, TranscriptSaveCallbacks, TranscriptSaveOverrides } from './kindSaveHooks'
import { trackPendingSave } from '../pendingSaves'
export type { SaveContext } from './kindSaveHooks'

export type { KindRecord } from './kindSaveHooks'
export type KindContext<K extends ObjectKind> = KindContexts[K]

/** What a save answers: saved or not, a panel's new id (person), or nothing. */
type SaveAnswer = boolean | string | void

/** Per-call, not bound: render passes its tracked view, an event a resolved one. */
export type EditorStateContext = {
  deps: ObjectStateHelpersDeps
  view: ReadModelView | null | undefined
  references: ObjectReferenceResolution
}

/** What a related section's row asks of the dock-item builders (their closures over per-kind state). */
export type RelatedDockContext = {
  taskDockItem: (task: TaskRecord, overrides?: Record<string, unknown>) => DockListItem
  noteRowDockItem: (row: NoteListRow, overrides?: Record<string, unknown>) => DockListItem
  projectDockItem: (project: ProjectRecord, overrides?: Record<string, unknown>) => DockListItem
  transcriptDockItem: (record: TranscriptRecord, overrides?: Record<string, unknown>) => DockListItem
  taskListToday: string
}
export type RelatedHidden = { hiddenPreviewContext: RelatedSectionRenderOptions['hiddenPreviewContext'] }

/** What the autosave hook holds for a kind's unsaved objects; the refs stay in the hook and are passed in. */
export type AutosaveContext = {
  objectFieldDraftsRef: { current: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>> }
  openedNoteReferencesRef: { current: Map<string, string> }
  recordingStartedTranscriptIds: ReadonlySet<string>
}

/** What a row's dock item asks of the list. Per-call data is in `args`. */
export type RowDockContext = {
  readModel: ReadModelListQuerySource | null | undefined
  selectedObjectIds: SelectedObjectIds
  objectListFiltersByKind: ObjectListFiltersByKind
  currentUserId: string
  taskListToday: string
  workspaceSearch: Record<string, string> | undefined
  draftField: ((key: string, field: string, fallback: unknown) => unknown) | undefined
  projectTreeCollapsed: ReadonlySet<string> | undefined
  toggleProjectTreeCollapsed: ((id: string) => void) | undefined
  openObjectKindPanel: (kind: ObjectKind, id: string, mode?: WorkspaceOpenMode) => void
  contextMenuState: (row: { pinned?: boolean; archived?: boolean }) => DockListItem['contextMenuState']
  scoped: (row: object, item: DockListItem) => DockListItem
  rowDockItem: <K extends BundledReadModelObjectListKind>(kind: K, row: ReadModelListRow<K>, overrides?: DockListItemOverrides) => DockListItem
  taskDockItem: (task: TaskRecord, overrides?: DockListItemOverrides) => DockListItem
  taskPreviewMetaItems: (task: TaskRecord) => DockListItem['metaItems']
}

/** `useObjectDragAndDrop`'s whole answer, as the dock list holds it. */
export type DockDragDrop = ReturnType<typeof useObjectDragAndDrop>
/** What a dock row's drag asks of the dock list. */
type DockRowDragContext = { dragDrop: DockDragDrop }
type DragHandler = (event: DragEvent<HTMLElement>) => void
/** A dock row's own drag behaviour: reorder or reparent by drag (the row is draggable when `start` is set). */
type DockRowDrag = {
  reorderable: boolean
  start?: DragHandler
  over: DragHandler
  leave: DragHandler
  drop: DragHandler
  /** It is the drop target of a drag over it (not a before/after reorder). */
  dropTarget: boolean
  /** X8: the same moves from the keyboard, among `items` (the rows of its list). */
  keyboardMove?: (items: DockListItem[]) => ObjectPreviewRowMove
}

/** What a kind's `calendarEntry` reads: every calendar kind's rows by id, so an entry finds its own. */
export type CalendarEntryContext = {
  rowsById: { readonly [K in CalendarItemKind]: Map<string, ReadModelListRow<K>> }
  taskListToday: string
  openEntry: CalendarEntryOpener
}
/** What a kind's related list controls read. Built once in ListFilterControls. */
export type RelatedFilterControlContext = {
  relatedControls: readonly RelatedListFilterControl[]
  relatedRecord: Record<string, string> | undefined
  relatedParentId: string | undefined
  updateRelated: (patch: RelatedListFilterState) => void
  taskListProjectOptions: string[]
  taskListAssigneeOptions: string[]
  listPersonOptions: string[]
  listProjectOptions: string[]
  listTaskOptions: string[]
  listTranscriptOptions: string[]
  projectSelectLabel: (id: string) => string
  personLabel: (id: string) => string
  teamLabel?: (id: string) => string
  taskSelectLabel: (id: string) => string
  transcriptSelectLabel: (id: string) => string
  taskListProjectLabel: (id: string) => string
}
/** What a kind's `calendarRowsById` reads the read model with. */
type CalendarRowsContext = { view: ReadModelView | null | undefined; taskListToday: string; limit: number }

/**
 * Per-call input first; the context is last and the composition root supplies it.
 * To add a row, see the rule at the top of this file.
 */
export type HookSpec<K extends ObjectKind> = {
  // Required by a capability the TOML declares.
  mergeObjects: { layer: 'app'; args: [ids: readonly string[]]; ctx: KindContext<K>; ret: Promise<void> }
  cloneDraft: { layer: 'app'; args: [record: KindRecord<K>]; ctx: KindContext<K>; ret: void | Promise<void> }
  // The calendar (a kind with `[calendar]`): its entry, how its rows are read by id, and its place in the calendar's order.
  calendarEntry: { layer: 'ui'; args: [row: CalendarIndexRow]; ctx: CalendarEntryContext; ret: CalendarEntry | null }
  calendarRowsById: { layer: 'ui'; args: [rows: readonly CalendarIndexRow[]]; ctx: CalendarRowsContext; ret: Map<string, ReadModelListRow<K>> }
  calendarOrder: { layer: 'ui'; args: []; ctx: object; ret: number }
  // Natural-language search phrases and related list filter controls: declared in `[code] hooks`.
  naturalSearch: { layer: 'ui'; args: []; ctx: object; ret: NaturalSearchSpec }
  relatedFilterControls: { layer: 'ui'; args: []; ctx: RelatedFilterControlContext; ret: ReactNode }
  // The calendar's own row filters and a control beside the kind's toggle: declared in `[code] hooks`.
  calendarRowFilters: { layer: 'ui'; args: [input: CalendarIndexRowQueryInput]; ctx: object; ret: Record<string, unknown> }
  calendarFilterExtra: { layer: 'ui'; args: [controls: { filters: CalendarFilters; onChange: (key: 'openTasksOnly', value: boolean) => void }]; ctx: object; ret: ReactNode }
  // Create and remove: a generic default for create, declared in `[code] hooks`. No arg is optional: `bindAppHooks` appends the shell after them.
  createObject: { layer: 'app'; args: [options: CreateOptions<K> | undefined]; ctx: KindContext<K>; ret: CreateResult }
  removeObject: { layer: 'app'; args: [arg: EditorStateArg<K>, options: { confirm?: boolean } | undefined]; ctx: KindContext<K>; ret: Promise<DeleteOutcome> }
  // Delete: a generic default (proceed), declared in `[code] hooks`.
  planDelete: { layer: 'app'; args: [record: KindRecord<K>]; ctx: KindContext<K>; ret: Promise<'proceed' | 'handled'> }
  // Save hooks: a generic default unless listed in `[code] hooks` (plan/cards/toml-keys.md, "Save hooks").
  isValid: { layer: 'app'; args: [record: KindRecord<K>]; ctx: KindContext<K>; ret: boolean | Promise<boolean> }
  prepareSave: { layer: 'app'; args: [saved: KindRecord<K>, context: SaveContext<K>]; ctx: KindContext<K>; ret: KindRecord<K> | false | Promise<KindRecord<K> | false> }
  writeTarget: { layer: 'app'; args: [saved: KindRecord<K>]; ctx: KindContext<K>; ret: KindWriter<K> | 'default' }
  requestExtras: { layer: 'app'; args: [saved: KindRecord<K>, existing: KindRecord<K> | undefined]; ctx: KindContext<K>; ret: Partial<SaveObjectRequest> }
  afterPersist: { layer: 'app'; args: [saved: KindRecord<K>]; ctx: KindContext<K>; ret: void }
  saveErrorEntry: { layer: 'app'; args: [path: string, error: unknown]; ctx: KindContext<K>; ret: Parameters<ShowAppError>[0] }
  blankRecord: { layer: 'app'; args: [objectId: string]; ctx: KindContext<K>; ret: KindRecord<K> }
  companionWrites: { layer: 'app'; args: [saved: KindRecord<K>, existing: KindRecord<K> | undefined]; ctx: KindContext<K>; ret: Promise<KindCompanionBatch> }
  refuseWrite: { layer: 'app'; args: [saved: KindRecord<K>, existing: KindRecord<K> | undefined]; ctx: KindContext<K>; ret: Error | undefined }
  saveRoute: { layer: 'app'; args: [panelObjectId: string, panel: unknown, deps: KindPanelSaveDeps<K>]; ctx: KindContext<K>; ret: WorkspacePanelDraftSaveResult }
  // Saves: tracked by key in `bindAppHooks`. `save` is on every kind (the default saves the record, person and project take their id); `saveById` and `saveWith` are transcript's.
  save: { layer: 'app'; args: [arg: EditorStateArg<K>]; ctx: KindContext<K>; ret: SaveAnswer | Promise<SaveAnswer> }
  saveById: { layer: 'app'; args: [id: string, overrides: TranscriptSaveOverrides | undefined, callbacks: Omit<TranscriptSaveCallbacks, 'previous'> | undefined]; ctx: KindContext<K>; ret: boolean | Promise<boolean> }
  saveWith: { layer: 'app'; args: [record: KindRecord<K>, overrides: TranscriptSaveOverrides | undefined, callbacks: TranscriptSaveCallbacks | undefined]; ctx: KindContext<K>; ret: boolean | Promise<boolean> }
  // A kind's own non-save functions (its factory's names), spread onto its actions at bind time. Listed in `[code] hooks`.
  extras: { layer: 'app'; args: []; ctx: KindContext<K>; ret: KindExtras[K] }
  // Rows of a list: a generic default (title and `[[preview]]` pills), declared in `[code] hooks`.
  rowDockItem: { layer: 'ui'; args: [row: ReadModelListRow<K>, overrides: DockListItemOverrides]; ctx: RowDockContext; ret: DockListItem }
  // Rows that drag to reorder or reparent: declared `dockRowDrag`. Any other row only drags as an object reference.
  dockRowDrag: { layer: 'ui'; args: [item: DockListItem, enabled: boolean]; ctx: DockRowDragContext; ret: DockRowDrag | undefined }
  // A kind whose search result previews as its own record dock item.
  searchPreviewDockItem: { layer: 'ui'; args: [id: string]; ctx: RowDockContext; ret: DockListItem | null }
  listDockItems: { layer: 'ui'; args: [rows: readonly ReadModelListRow<K>[]]; ctx: RowDockContext; ret: DockListItem[] }
  // Dirty and valid of a panel's record: a generic default (schema-driven), declared in `[code] hooks`.
  editorState: { layer: 'ui'; args: [arg: EditorStateArg<K>]; ctx: EditorStateContext; ret: ObjectEditorState }
  // What a panel's editor state and save take: the loaded record or a blank by default; person and project pass their id, transcript builds from drafts.
  panelArg: { layer: 'ui'; args: [id: string]; ctx: PanelArgContext; ret: EditorStateArg<K> }
  // A "New <kind>" panel under its own provisional id, which keys its draft (APP-2); returns the id.
  openNamedDraft: { layer: 'app'; args: [mode: WorkspaceOpenMode | undefined]; ctx: KindContext<K>; ret: string }
  // When an unsaved object of the kind may first be autosaved: a note once its body has text (NF4), a transcript once its recording starts.
  unsavedAutosaveReady: { layer: 'ui'; args: [objectId: string]; ctx: AutosaveContext; ret: boolean }
  // A kind whose untouched new object is not written by save-all (NF4); a transcript is saved by hand before its recording starts.
  heldBackOnSaveAll: { layer: 'ui'; args: []; ctx: object; ret: true }
  // A related section's row of the kind, where the generic title row does not do (reorder, previews).
  relatedDockItem: { layer: 'ui'; args: [record: KindRecord<K>, options: RelatedSectionRenderOptions, hidden: RelatedHidden]; ctx: RelatedDockContext; ret: DockListItem | null }
  // Chooser text to one object of the kind (KIND-3): person goes through the person resolver; every other kind through the read model's exact title lookup.
  recordChooser: { layer: 'ui'; args: [view: ReadModelView, text: string, options: ReferenceChoosingOptions]; ctx: object; ret: ReferenceChoice }
}

export type HookName = keyof HookSpec<ObjectKind>
type HookLayer = HookSpec<ObjectKind>[HookName]['layer']
type HookNameIn<L extends HookLayer> = { [N in HookName]: HookSpec<ObjectKind>[N]['layer'] extends L ? N : never }[HookName]

/** What a hook module implements. */
export type HookFn<K extends ObjectKind, N extends HookName> =
  (...args: [...HookSpec<K>[N]['args'], ctx: HookSpec<K>[N]['ctx']]) => HookSpec<K>[N]['ret']
/** What shared code calls: the same hook with its context already supplied. */
export type BoundHook<K extends ObjectKind, N extends HookName> =
  (...args: HookSpec<K>[N]['args']) => HookSpec<K>[N]['ret']

type DeclaredIn<L extends HookLayer, K extends ObjectKind> = KindDeclaredHooks[K] & HookNameIn<L>

/** A kind's module for one layer: every declared hook is required, every other hook is forbidden. */
export type LayerHooks<L extends HookLayer, K extends ObjectKind> =
  { [N in DeclaredIn<L, K>]: HookFn<K, N> } & { [N in Exclude<HookNameIn<L>, DeclaredIn<L, K>>]?: never }

export type HookRegistry<L extends HookLayer> = { [K in ObjectKind]: LayerHooks<L, K> }

/** The kinds the TOML says have hook N. */
export type KindsWith<N extends HookName> = { [K in ObjectKind]: N extends KindDeclaredHooks[K] ? K : never }[ObjectKind]

/** App hooks every kind has: the generic default unless the kind declares its own. */
type DefaultedAppHook = 'createObject' | 'save'
/** `kindActions.task.mergeObjects(ids)`. `kindActions.team.mergeObjects` does not exist; `createObject` is on every kind. */
export type KindActions = { readonly [K in ObjectKind]:
  { readonly [N in Exclude<DeclaredIn<'app', K>, 'extras'> | DefaultedAppHook]: BoundHook<K, N> } & Readonly<KindExtras[K]> }
/** Each kind's defaults, as hook functions taking the shell last. */
export type DefaultAppHooks = (kind: ObjectKind) => Readonly<Record<string, unknown>>
/** What the defaults read from the shell, on top of every kind's context. */
export type DefaultHookContext = {
  workspaceReady: boolean
  sessionVaultId: string | undefined
  records: KindRecords
  draftField: DraftFieldRead
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  openObjectKindPanel: OpenObjectKindPanel
}

/** Every kind's context at once: the one object the composition root passes. */
type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (i: infer I) => void ? I : never
export type ShellHookContext = UnionToIntersection<KindContexts[ObjectKind]> & DefaultHookContext

/** Either the hook of one kind or, for a kind only known at run time, each kind's own hook (never merged). */
export type AnyKindBoundHook<N extends HookName> = { [K in KindsWith<N>]: BoundHook<K, N> }[KindsWith<N>]

// Helpers. Each is an overload over one loose implementation, so nothing needs a double cast.

type LooseFn = (...args: unknown[]) => unknown
export type LooseHooks = Readonly<Record<string, Readonly<Record<string, unknown>>>>

/**
 * The raw hook, for a layer whose context comes from the call (ui, readModel, record).
 * The return type is an indexed mapped type, not `HookFn<K, N>`: a union K gives a union of functions,
 * which no single kind's record can be passed to, and a generic K still resolves to `HookFn<K, N>`.
 */
export function kindHook<N extends HookName, K extends KindsWith<N>>(
  registry: HookRegistry<HookSpec<ObjectKind>[N]['layer']>,
  kind: K,
  name: N,
): { [P in K]: HookFn<P, N> }[K]
export function kindHook(registry: LooseHooks, kind: string, name: string): unknown {
  return registry[kind]?.[name]
}

/** A ui, record or readModel hook for a generic kind: undefined when the kind doesn't declare it. */
export function kindHookIfDeclared<N extends HookName, K extends ObjectKind>(registry: HookRegistry<HookSpec<ObjectKind>[N]['layer']>, kind: K, name: N): HookFn<K, N> | undefined
export function kindHookIfDeclared(registry: LooseHooks, kind: string, name: string): unknown {
  return registry[kind]?.[name]
}

/**
 * The app hooks whose call is a write, or a step before one: quit, a vault switch and a sync wait until it is dispatched (pendingSaves.ts).
 * Not `mergeObjects`: it waits for the user's answer in a dialog, so each merge tracks its part after the answer. Not a remove: `removeObjects` tracks it after the confirm.
 */
export const TRACKED_WRITE_HOOKS: ReadonlySet<string> = new Set(['save', 'saveById', 'saveWith', 'createObject', 'cloneDraft'])

/**
 * Supplies the context to every app hook of every kind, with no per-kind line. Called once by the composition root.
 * The one place a save is tracked: by the hook's key, so no name match can miss it. `trackPendingSave` hands back a
 * synchronous answer unchanged: that write is already dispatched. A promise is held until it settles, failed or not.
 */
export function bindAppHooks(registry: HookRegistry<'app'>, shell: ShellHookContext, defaults: DefaultAppHooks): KindActions
export function bindAppHooks(registry: LooseHooks, shell: unknown, defaults: DefaultAppHooks): unknown {
  const bindOne = (name: string, fn: LooseFn): LooseFn => {
    const bound: LooseFn = (...args) => fn(...args, shell)
    return TRACKED_WRITE_HOOKS.has(name) ? (...args) => trackPendingSave(bound(...args)) : bound
  }
  return Object.fromEntries(Object.entries(registry).map(([kind, hooks]) => {
    const { extras, ...named } = hooks
    const bound = Object.fromEntries(Object.entries({ ...defaults(kind as ObjectKind), ...named }).map(([name, fn]) => [name, bindOne(name, fn as LooseFn)]))
    return [kind, { ...bound, ...(extras ? (extras as LooseFn)(shell) as object : {}) }]
  }))
}

/** Creates an object of a kind only known at run time. Generic, so `actions[kind]` and the options stay tied. */
export function createKindObject<K extends ObjectKind>(actions: KindActions, kind: K, options?: CreateOptions<K>): CreateResult {
  return actions[kind].createObject(options)
}

/** Shared code generic over the kind: `boundHook(actions, kind, 'prepareSave')(record)`. */
export function boundHook<N extends HookName, K extends KindsWith<N>>(actions: KindActions, kind: K, name: N): { [P in K]: BoundHook<P, N> }[K]
export function boundHook(actions: LooseHooks, kind: string, name: string): unknown {
  return actions[kind]?.[name]
}

/** Shared code holding a run-time `ObjectKind`: undefined when the kind does not have the hook. */
export function boundHookIfDeclared<N extends HookName>(actions: KindActions, kind: ObjectKind, name: N): AnyKindBoundHook<N> | undefined
export function boundHookIfDeclared(actions: LooseHooks, kind: string, name: string): unknown {
  return actions[kind]?.[name]
}
