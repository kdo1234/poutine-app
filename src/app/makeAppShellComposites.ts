/**
 * Wave 14 composite. Bundles 25+ small make* / build* factory calls that
 * AppShellInner.tsx previously made one-by-one (each as a ~3-15 line literal).
 *
 * Accepts a single dense input bag containing every dependency name
 * referenced below. Returns a single dense flat bag with every output exposed
 * via the names AppShellInner uses. AppShellInner.tsx imports this once,
 * calls it once, then destructures the outputs in a single block.
 *
 * Many helpers depend on later-declared values; those callers pass small
 * arrow wrappers that close over the outer-scope binding, which is fine
 * because none of the `make*` constructors invokes its callback during
 * construction.
 */
import type { BundledObjectReadModelListRows } from './objectReadModelListBundles'
import type { KindRecords } from '../domain/workspaceObjects'
import { runModelSetupAction } from './modelSetupActions'
import type { VaultRecordsCoreApi } from './contexts/VaultRecordsContextTypes'
import type { ModelSetupAction } from '../domain/modelPickerRows'
import { publishTaskCreatedNotice } from './appNoticeStore'
import { teamReferenceLabel } from './teamReferences'
import { indexedReferenceLabel, objectReferenceResolutionFor } from './objectReferenceResolution'
import { chatContextOptionsFromReadModel } from './chatContextOptions'
import { emailHolderIdFromReadModel } from './personReferenceReadModel'
import { personFileRead } from './objectWriteLoad'
import { resolvePersonReferencesOverReader } from './personDirectory'
import { loadedObjectIdTaken, unusedObjectIdIn } from './objectIdReadModel'
import { referenceSearchesFor } from './referenceOptionSearch'
import { resolvedReferenceFromReadModel } from './referenceOptionSearch'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import {
  makeSlashReferenceResolver,
  makeOpenObjectDraftHelpers,
  makeCreateWorkspaceTask,
  makeTranscriptTaskSuggestionActions,
  makeSettingsActions,
  makeSelectedObjectIdActions,
  makeTaskDraftActions,
  makePersonProjectDraftHelpers,
  makeChatCreationContext,
  makeOpenPanelMenuHandlers,
  makeTranscriptPanelHelpers,
  makeObjectStateHelpers,
  makeClearObjectEditorState,
  makeListMetaHelpers,
  makeObjectPinDeleteActions,
  makeTaskSnoozeActions,
  makeObjectChatActions,
  makePanelOpeners,
  makeRawPanelHelpers,
  makeObjectReferenceExists, makeObjectReferenceLabel,
  makeRunAppAction,
  makePanelIconHelpers,
  makePeopleArrayActions,
  makeOpenRawObjectText,
  makeRawPathForObject,
  makeReloadVaultFromDisk,
  makeOpenVaultSearchForText,
  makeWorkspacePanelChrome,
  makeOpenCalendarDayContextMenu,
  makeDockItemFactories,
  makePanelRenderHelpers,
  makeListBodyBuilders,
  makeListPanelInstanceFactories,
  makePanelFindHelpers,
  makeRenderPanelShell,
  buildChatContextControlsProps,
  buildListFilterControlsProps,
} from './appShellFactories'
import { makeMenuActions } from './panelMenuActions'
import { makeRenamePerson, makePersonPanelRoute, makeProjectPanelSave, makeOpenNamedObjectDraft, makeOpenObjectReference } from './orchestrators'
import { makeObjectDeleteOps } from './objectDeleteOps'
import { appHooks } from './kindHooks/appHooks.generated'
import { bindAppHooks, boundHookIfDeclared, createKindObject, type KindActions, type ShellHookContext } from './kindHooks/kindHooks'
import type { TaskDeleteSeriesPorts } from './kindHooks/task.app'
import { captureDroppedFiles } from './kindHooks/source.app'
import type { CreateOptions } from './kindHooks/kindCreators'
import { runDeleteSeriesFlow, type DeleteFlowDeps } from './deleteFlow'
import { confirmDestructiveChoice } from '../platform/confirmDestructive'
import { openChatAction } from './actions/chatActions'
import { shellCallbacks } from './actions/shellActions'
import { removeJustCreated, removeObjects, type DeleteOutcome, type ObjectRemoveDeps, type RemoveObjects } from './objectRemove'
import { appDeletePorts, appRemoveJustCreatedDeps, appRunDeleteSet, type AppDeleteRunnerInput } from './deleteOperationRunnerDeps'
import type { DeleteOperationEntry } from './objectDeleteOperation'
import type { ScopedVaultReindexDeps } from '../services/scopedVaultReindex'
import { singleDeleteLabel } from '../domain/deleteWording'
import { appDeleteGatePorts } from './deleteGatePorts'
import type { DeleteTarget } from './deleteGate'
import { isObjectKind, objectKinds } from '../domain/objectKindConfig'
import { setVaultChatArchived } from '../services/chatVault'
import { objectDisplayTitle } from '../domain/objectTitles'
import { type ShowAppError, appErrorDetailEntry } from '../services/vaultFileErrorMessage'
import { loadMirrorLinks, platformVaultTextFiles } from '../services/trackerMirror/trackerMirrorFiles'
import { showDeleteBlocked } from './appShellMiscHelpers'
import { objectListKindForSection } from '../domain/objectListConfig'
import type { ObjectKind, ObjectKindRecordMap, ProjectRecord, TaskRecord, SelectedObjectIds } from '../domain/types'
import type { DockListMore, WorkspaceOpenMode, WorkspacePanel, WorkspaceSection } from './types'
import { AppAction } from './appActions'
import { plainClickOpenMode } from './openModeForClick'
import { queryChatSearchRows } from './chatReadModelRows'
import { hasReadModelRows, readModelListAvailability } from './readModelListRows'
import { objectSummaryForIdFromReadModel } from './objectSummaryReadModel'
import type { ChatContextScope } from '../components/useChatContext'
import type { ObjectListCreateTemplate, ObjectListFiltersByKind } from '../domain/objectListConfig'
import type { ObjectRepository } from '../services/objectRepository'
import { vaultSettingsKeyFor } from '../services/vaultSettings'
import { peopleDirectoryLookupDeps, requestPeopleDirectoryLookup, savePersonWith } from './peopleDirectoryLookups'
import type { VaultSettings } from '../services/vaultSettings'
import type { AppShellForwardRefs } from './useAppShellForwardRefs'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { VaultRowScope } from './vaultRowScope'
import type { ListVaultControls } from './listVaultControls'
import type { MergedListPaging } from './useMergedListPaging'
import type { CalendarFilters } from './types'
import type { GlobalSearchFilters } from '../domain/objectListConfig'
import { calendarEntriesFromReadModel } from './useCalendarMemos'
import { calendarMonthGridRange } from './calendarIndexRows'
import { listGlobalSearchRows } from './useMergedMainLists'
import { runPanelAction } from './panelLifecycle'

/**
 * The shell fields this composite reads without declaring a type (the call site is a dense bag). Each is typed `never`
 * so it fits any parameter; a named key list, not an index signature, so `noUncheckedIndexedAccess` has nothing to widen.
 */
type UndeclaredShellField =
  | 'arrangeWorkspacePanelTab'
  | 'availableModels'
  | 'calendarAnchor'
  | 'calendarEntriesByDate'
  | 'calendarFilters'
  | 'calendarListAvailability'
  | 'calendarMode'
  | 'calendarTruncatedKinds'
  | 'calendarViewForKey'
  | 'chatContextPersonId'
  | 'chatContextProjectId'
  | 'chatContextTaskId'
  | 'chatContextTranscriptId'
  | 'currentUserDraftId'
  | 'currentUserDraftInvalid'
  | 'dock'
  | 'draftField'
  | 'expandedWorkspacePanelId'
  | 'filteredCalendarDates'
  | 'flushUnsavedData'
  | 'globalSearchAvailability'
  | 'globalSearchDraft'
  | 'globalSearchFilters'
  | 'globalSearchFiltersAreActive'
  | 'globalSearchQuery'
  | 'globalSearchRows'
  | 'hasDraft'
  | 'hierarchicalProjectListRows'
  | 'isWorkspaceObjectPersisted'
  | 'listFilterPopover'
  | 'listPersonOptions'
  | 'listProjectOptions'
  | 'listSelectionForKey'
  | 'listTaskOptions'
  | 'listTranscriptOptions'
  | 'listOptionsError'
  | 'markObjectFieldTouched'
  | 'modelOptionLabel'
  | 'modelReadinessReason'
  | 'nextTaskSequenceForContext'
  | 'objectFieldDrafts'
  | 'objectFieldDraftsRef'
  | 'officialTaskExtractorConfig'
  | 'officialTaskExtractorTomlDraft'
  | 'openCalendarEntry'
  | 'openPanelMenuPointerRef'
  | 'openPanelMenuTimerRef'
  | 'panelFindInputRefs'
  | 'panelFindState'
  | 'patchDraft'
  | 'patchDrafts'
  | 'pendingPeopleArrayPersonTargets'
  | 'pendingSingleReferenceTargets'
  | 'personReferenceLabel'
  | 'previewPersonNames'
  | 'previewPersonRefs'
  | 'projectNameFor'
  | 'publishLoadedWorkspaceObject'
  | 'relatedFilters'
  | 'restoreChatContextForChat'
  | 'saveManyObjectMutations'
  | 'saveObjectMutation'
  | 'scopedObjectListFiltersAreActiveForKey'
  | 'scopedObjectListFiltersForKey'
  | 'scopedSearchFiltersAreActiveForKey'
  | 'scopedSearchFiltersForKey'
  | 'scopedTaskFiltersAreActiveForKey'
  | 'scopedTaskFiltersByKey'
  | 'scopedTaskFiltersForKey'
  | 'selectedModel'
  | 'setActiveRightWorkspaceTabIds'
  | 'setActiveWorkspaceSection'
  | 'setActiveWorkspaceTabId'
  | 'setCalendarAnchor'
  | 'setCalendarMode'
  | 'setChatMessageScrollTargets'
  | 'setCurrentUserDraft'
  | 'setExpandedWorkspacePanelId'
  | 'setFocusedWorkspacePanelId'
  | 'setGlobalSearchDraft'
  | 'setGlobalSearchFilters'
  | 'setGlobalSearchQuery'
  | 'setIdPopover'
  | 'setListFilterPopover'
  | 'setListSelectionForKey'
  | 'setObjectChatMenu'
  | 'setObjectContextMenu'
  | 'setObjectFieldDrafts'
  | 'setObjectListFiltersForKind'
  | 'setObjectSaveAttempts'
  | 'setObjectSaveErrors'
  | 'setObjectTouchedFields'
  | 'setOfficialTaskExtractorConfig'
  | 'setOfficialTaskExtractorTomlDraft'
  | 'setOpenPanelMenu'
  | 'setPanelFindState'
  | 'setRightWorkspaceTabGroups'
  | 'setScopedObjectListFiltersForKey'
  | 'setScopedSearchFiltersForKey'
  | 'setScopedTaskFiltersForKey'
  | 'setSelectedObjectIds'
  | 'setTaskListSearchForKey'
  | 'setVaultSettings'
  | 'setWorkspacePanels'
  | 'setWorkspaceReady'
  | 'setWorkspaceTabContextMenu'
  | 'systemPromptDraft'
  | 'taskEval'
  | 'taskListAssigneeOptions'
  | 'taskListProjectOptions'
  | 'taskListSearchForKey'
  | 'taskListToday'
  | 'toggleNotifications'
  | 'transcriptDraftSave'
  | 'transcription'
  | 'updateCalendarFilter'
  | 'updateCalendarViewForKey'
  | 'updateWorkspaceSearch'
  | 'vaultOpsRef'
  | 'vaultPath'
  | 'workspacePanelsRef'
  | 'workspaceReady'
  | 'workspaceSearch'
  | 'workspaceSectionMeta'
type UndeclaredShellFields = { readonly [K in UndeclaredShellField]: never }

type AppShellCompositeInput = {
  rows: BundledObjectReadModelListRows
  records: KindRecords
  byId: VaultRecordsCoreApi['byId']
  /** The window's mounted vault — panels composed here are scoped to it (Phase 8 D2). */
  sessionVaultId: string
  objectListFiltersByKind: ObjectListFiltersByKind
  objectRepository: Pick<ObjectRepository, 'getObject' | 'getObjectResult'>
  vaultSettings: VaultSettings
  /** The delete check settles pending edits first: `useObjectDraft`'s save-all, then the write coordinator's flush. Late-bound by the shell. */
  clearDraft: (key: string) => void
  confirmDelete: (label: string, ids?: readonly string[]) => Promise<boolean>
  selectedObjectIds: SelectedObjectIds
  showAppError: ShowAppError
  /** The project delete: first offers to move children up, then `removeObjects`. */
  projectRemove: (projectId: string, options?: { confirm?: boolean; record?: ProjectRecord }) => Promise<DeleteOutcome>
  flushVaultWrites: () => Promise<void>
  /** What a scoped reindex of this window's state needs (a delete operation's, and its undo's). */
  scopedReindexDeps: () => ScopedVaultReindexDeps
  /** A delete operation takes this object out of the window's state; `endObjectDelete` settles it. */
  beginObjectDelete: (id: string) => void
  endObjectDelete: (id: string, landed: boolean) => void
  /** The one undo list. */
  recordDeleteEntry: (entry: DeleteOperationEntry) => void
  /** The shell's tracked view of the primary vault (render-time reads, READ-7). */
  readModelView: ReadModelView
  /** Multi-vault M2: the session view main lists read (merged across vaults; the primary while one vault is mounted). */
  sessionView: ReadModelView
  /** The primary vault's reader (event-time reads). */
  readModel: ReadModelReader
  vaultRowScope: VaultRowScope
  /** Multi-vault M2 step 7: vault filter, create-in-vault, per-list index and cursor paging of merged lists. */
  listVaults?: ListVaultControls
  /** "Load more" paging of lists while one vault is mounted. */
  listPaging?: MergedListPaging
  mergedListMore?: Partial<Record<string, DockListMore>>
  mergedSearchMore?: DockListMore
  workspacePanels: WorkspacePanel[]
  kindActions: KindActions
  chatContextForChat: (chatId: string) => ChatContextScope
  projectTreeCollapsed?: ReadonlySet<string>
  offerArchiveScope: () => Promise<number | null>
}

export function makeAppShellComposites(input: AppShellCompositeInput) {
  // The call checks the fields declared above. Named fields keep those types; every other shell field is read here.
  const i = input as unknown as AppShellCompositeInput & UndeclaredShellFields
  // Resolve later-defined locals via let-bindings so earlier arrow wrappers
  // can close over them safely.
  // (panelOpeners, selectedObjectIdActions, openPanelMenuHandlers, etc.)
  // We define them as soon as their inputs are ready; downstream code uses
  // their direct references.
  const objectListFiltersByKind = i.objectListFiltersByKind

  const selectedObjectIdActions = makeSelectedObjectIdActions(i.setSelectedObjectIds)
  const setSelectedObjectId = (...args: Parameters<typeof selectedObjectIdActions.setSelectedObjectId>) => selectedObjectIdActions.setSelectedObjectId(...args)
  const clearSelectedObjectId = (...args: Parameters<typeof selectedObjectIdActions.clearSelectedObjectId>) => selectedObjectIdActions.clearSelectedObjectId(...args)

  const openPanelMenuHandlers = makeOpenPanelMenuHandlers({
    workspaceReady: i.workspaceReady, openPanelMenuTimerRef: i.openPanelMenuTimerRef,
    openPanelMenuPointerRef: i.openPanelMenuPointerRef,
    setObjectContextMenu: i.setObjectContextMenu,
    setWorkspaceTabContextMenu: i.setWorkspaceTabContextMenu, setOpenPanelMenu: i.setOpenPanelMenu,
  })
  const clearOpenPanelMenuTimer = () => openPanelMenuHandlers.clearOpenPanelMenuTimer()

  const taskDraftActions = makeTaskDraftActions({ draftField: i.draftField, patchDrafts: i.patchDrafts })
  const taskEditorDraft = taskDraftActions.taskEditorDraft
  const updateTaskDraft = taskDraftActions.updateTaskDraft
  const setTaskAssigneeDraft = taskDraftActions.setTaskAssigneeDraft

  const personProjectDraftHelpers = makePersonProjectDraftHelpers({
    projectById: i.byId.project,
    personById: i.byId.person,
    projectReferenceLabel: (id) => indexedReferenceLabel(objectReferenceResolutionFor(i.readModelView).forKind('project'), id),
    draftField: i.draftField, personReferenceLabel: i.personReferenceLabel,
  })

  const chatCreationContext = makeChatCreationContext({
    chatContextProjectId: i.chatContextProjectId,
    chatContextTaskId: i.chatContextTaskId, chatContextTranscriptId: i.chatContextTranscriptId,
  })

  const transcriptPanelHelpers = makeTranscriptPanelHelpers({
    transcriptRecords: i.records.transcript,
    readModelView: i.readModelView,
    draftField: i.draftField, hasDraft: i.hasDraft,
  })

  const objectStateHelpers = makeObjectStateHelpers({
    tasks: i.records.task, notes: i.records.note, records: i.records,



    readModelView: i.readModelView, readModel: i.readModel,
    objectFieldDrafts: i.objectFieldDrafts,
    draftField: i.draftField,
    taskEditorDraft,
    projectParticipantIdsFor: transcriptPanelHelpers.projectParticipantIdsFor,
    transcriptDraftValuesFor: transcriptPanelHelpers.transcriptHelpersFor,
  })

  const clearObjectEditorState = makeClearObjectEditorState({
    setObjectSaveErrors: i.setObjectSaveErrors,
    setObjectSaveAttempts: i.setObjectSaveAttempts,
    setObjectTouchedFields: i.setObjectTouchedFields,
  })

  const listMetaHelpers = makeListMetaHelpers({
    projectRecords: i.records.project, tasks: i.records.task,
    projectById: i.byId.project,
    vaultSettings: i.vaultSettings, readModel: i.readModelView,
    personReferenceLabel: i.personReferenceLabel,
    previewPersonNames: i.previewPersonNames, previewPersonRefs: i.previewPersonRefs,
  })

  const panelIconHelpers = makePanelIconHelpers({
    expandedWorkspacePanelId: i.expandedWorkspacePanelId,
    setExpandedWorkspacePanelId: i.setExpandedWorkspacePanelId,
    setFocusedWorkspacePanelId: i.setFocusedWorkspacePanelId,
    setObjectContextMenu: i.setObjectContextMenu, setObjectChatMenu: i.setObjectChatMenu,
    setIdPopover: i.setIdPopover,
  })

  // A choosing moment's person resolution (a dictated name): through the reader (KIND-3).
  const resolvePersonReferences = (texts: readonly string[]) => resolvePersonReferencesOverReader(i.readModel, texts, { personRecords: i.records.person, currentUserId: i.vaultSettings.currentUserId })
  const peopleArrayActions = makePeopleArrayActions({
    draftField: i.draftField, patchDraft: i.patchDraft, resolvePersonReferences,
  })

  // The registry is made below (makeRunAppAction); these ports run its ids when called, never while this function builds (APP-1).
  const shell = () => shellCallbacks(navActions)
  const openObjectPanel = (...a: Parameters<ReturnType<typeof shellCallbacks>['openObjectPanel']>) => shell().openObjectPanel(...a)

  const panelOpeners = makePanelOpeners({
    sessionVaultId: i.sessionVaultId,
    workspacePanels: i.workspacePanels, workspacePanelsRef: i.workspacePanelsRef,
    setActiveWorkspaceSection: i.setActiveWorkspaceSection, setWorkspacePanels: i.setWorkspacePanels,
    setChatMessageScrollTargets: i.setChatMessageScrollTargets,
    arrangeWorkspacePanelTab: i.arrangeWorkspacePanelTab, openObjectPanel: openObjectPanel,
    setSelectedObjectId, taskEval: i.taskEval,
  })

  const openWorkspaceSection = (...a: Parameters<typeof panelOpeners.openWorkspaceSection>) => panelOpeners.openWorkspaceSection(...a)
  const openChatPanelInNewGroup = (...a: Parameters<typeof panelOpeners.openChatPanelInNewGroup>) => panelOpeners.openChatPanelInNewGroup(...a)

  const { resolveSlashReference, resolveSlashReferenceList } = makeSlashReferenceResolver({
    readModel: i.readModel, projectRecords: i.records.project, personRecords: i.records.person,
    currentUserId: i.vaultSettings.currentUserId,
  })

  const { openTaskDraft, openTranscriptDraft } = makeOpenObjectDraftHelpers({
    sessionVaultId: i.sessionVaultId,
    patchDrafts: i.patchDrafts, setSelectedObjectId,
    setActiveWorkspaceSection: i.setActiveWorkspaceSection,
    setWorkspacePanels: i.setWorkspacePanels, openObjectPanel: openObjectPanel,
  })

  const createWorkspaceTask = makeCreateWorkspaceTask({
    sessionVaultId: i.sessionVaultId,
    nextTaskSequenceForContext: i.nextTaskSequenceForContext,
    saveObjectMutation: i.saveObjectMutation,
    setSelectedObjectId, setActiveWorkspaceSection: i.setActiveWorkspaceSection,
    openObjectPanel: openObjectPanel, setWorkspacePanels: i.setWorkspacePanels,
    onCreated: (task, options) => { publishTaskCreatedNotice(task, options) },
  })

  const {
    taskSuggestionDraftText, updateTranscriptTaskSuggestion, removeTranscriptTaskSuggestion,
  } = makeTranscriptTaskSuggestionActions({
    draftField: i.draftField, patchDraft: i.patchDraft,
    markObjectFieldTouched: i.markObjectFieldTouched, transcriptDraftSave: i.transcriptDraftSave,
  })

  const openNamedObjectDraft = makeOpenNamedObjectDraft({ workspaceReady: i.workspaceReady, kindActions: i.kindActions })

  const { saveSystemPromptSetting, reloadOfficialTaskExtractorSetting } = makeSettingsActions({
    workspaceReady: i.workspaceReady, vaultPath: i.vaultPath, vaultSettings: i.vaultSettings,
    systemPromptDraft: i.systemPromptDraft, currentUserDraftInvalid: i.currentUserDraftInvalid,
    currentUserDraftId: i.currentUserDraftId,
    officialTaskExtractorTomlDraft: i.officialTaskExtractorTomlDraft, officialTaskExtractorConfig: i.officialTaskExtractorConfig,
    setVaultSettings: i.setVaultSettings, setCurrentUserDraft: i.setCurrentUserDraft,
    setOfficialTaskExtractorConfig: i.setOfficialTaskExtractorConfig,
    setOfficialTaskExtractorTomlDraft: i.setOfficialTaskExtractorTomlDraft,
  })

  const mirroredProjectIds = async () => new Set((await loadMirrorLinks(platformVaultTextFiles(i.vaultPath))).map((link) => link.poutineProjectId).filter(Boolean))
  const mergedIds = async (kind: ObjectKind, id: string) => {
    const result = await i.objectRepository.getObjectResult(kind, id)
    if (result.status === 'loaded') return (result.object as { mergedIds?: string[] }).mergedIds ?? []
    if (result.status === 'missing') return []
    throw new Error(result.error)
  }
  const gatePorts = () => appDeleteGatePorts({
    root: i.vaultPath, reader: i.readModel, saveAllDirty: () => shell().saveAllDirty(), flushWrites: i.flushVaultWrites,
    loadObject: (kind, id) => i.objectRepository.getObjectResult(kind, id),
    currentUserId: () => Promise.resolve(i.vaultSettings.currentUserId || ''),
    mirroredProjectIds, mergedIds,
  })
  const deleteRunnerInput: AppDeleteRunnerInput = {
    vaultPath: i.vaultPath,
    scopedReindexDeps: i.scopedReindexDeps,
    beginObjectDelete: i.beginObjectDelete,
    endObjectDelete: i.endObjectDelete,
    afterObjectDelete: (kind, id) => {
      i.clearDraft(id)
      if (i.selectedObjectIds[kind] === id) clearSelectedObjectId(kind)
      runPanelAction(navActions, 'panel.close', `${kind}:${id}`)
    },
    recordEntry: i.recordDeleteEntry,
    showFailed: (message) => i.showAppError(appErrorDetailEntry('delete', message)),
  }
  const runDeleteSet = appRunDeleteSet(deleteRunnerInput)
  const deleteOperationPorts = () => appDeletePorts(deleteRunnerInput)
  /** The blocked dialog's "Archive instead": the same archive as the menus' (no subtree question). */
  const archiveTargets = async (targets: readonly DeleteTarget[]) => {
    for (const target of targets) {
      if (isObjectKind(target.kind)) objectPinDeleteActions.setObjectArchived(target.kind, target.id, true)
      else await setVaultChatArchived(i.vaultPath, target.id, true)
    }
  }
  const openDeleteLinker = (kind: string, id: string) => {
    if (kind === 'chat' || isObjectKind(kind)) openObjectHandler({ kind, id })
  }
  const deleteFlowDeps = (): DeleteFlowDeps => ({
    gatePorts,
    confirmDelete: (text) => i.confirmDelete(text),
    showMessage: showDeleteBlocked,
    runDelete: runDeleteSet,
    archiveTargets,
    openObject: openDeleteLinker,
  })
  const chainMembers = (rootId: string) => i.readModel.query('recurringChainMembers', { rootId })
  const deleteSeriesFlow = (task: { id: string; recurrenceSourceId?: string; title: string }) => runDeleteSeriesFlow({ ...deleteFlowDeps(), chainMembers }, task)
  // Only `deleteSeries` is supplied: planDelete reads nothing else. The other hooks of the bound
  // registry are not called from here (the full shell context arrives with E10).
  const deleteSeries: TaskDeleteSeriesPorts = {
    chainMembers,
    showMessage: showDeleteBlocked,
    choose: (options) => confirmDestructiveChoice(options),
    archive: (id) => archiveTargets([{ kind: 'task', id }]),
    runSeries: deleteSeriesFlow,
  }
  const deleteHookActions = bindAppHooks(appHooks, { deleteSeries } as ShellHookContext, () => ({}))
  const planDelete: NonNullable<ObjectRemoveDeps['planDelete']> = async (target) => {
    const hook = boundHookIfDeclared(deleteHookActions, target.kind, 'planDelete')
    if (!hook) return 'proceed'
    const record = await i.objectRepository.getObject(target.kind, target.id)
    // No record to plan from: the gate still refuses a first occurrence that later ones link to.
    return record ? hook(record as Parameters<typeof hook>[0]) : 'proceed'
  }
  const removeObjectsBound: RemoveObjects = (targets, label, options) => removeObjects({
    ...deleteFlowDeps(),
    workspaceReady: () => i.workspaceReady,
    planDelete,
  }, targets, label, options)

  const objectDeleteOps = makeObjectDeleteOps({
    byKind: Object.fromEntries(objectKinds.map((kind) => [kind, i.byId[kind]])) as { [K in ObjectKind]: Map<string, ObjectKindRecordMap[K]> },
    remove: (kind, record, options) => {
      const title = objectDisplayTitle(kind, record)
      return removeObjectsBound([{ kind, id: record.id, title }], singleDeleteLabel(kind, title), options)
    },
    projectRemove: (record, options) => i.projectRemove(record.id, { ...options, record: record as ProjectRecord }),
  })

  const justCreatedDeps = appRemoveJustCreatedDeps(deleteRunnerInput)
  const objectPinDeleteActions = makeObjectPinDeleteActions({
    workspaceReady: i.workspaceReady, records: i.records,
    resolveWorkspaceObject: (kind, id) => i.objectRepository.getObject(kind, id),
    isWorkspaceObjectPersisted: i.isWorkspaceObjectPersisted,
    saveObjectMutation: i.saveObjectMutation,
    publishLoadedWorkspaceObject: i.publishLoadedWorkspaceObject,
    removeObjects: removeObjectsBound, objectDeleteOps, deleteSeries: deleteSeriesFlow,
    removeJustCreated: (kind, ids) => removeJustCreated(justCreatedDeps, kind, ids),
    objectDescendantIds: (kind, id) => {
      const ids = i.readModelView.read('objectDescendantIds', { kind, id })
      if (!Array.isArray(ids)) throw new Error('Descendants are not loaded.')
      return ids.filter((descendant) => descendant !== id)
    },
    offerArchiveScope: () => i.offerArchiveScope(),
  })

  const taskSnoozeActions = makeTaskSnoozeActions({
    workspaceReady: i.workspaceReady,
    taskRecords: i.records.task,
    isWorkspaceObjectPersisted: i.isWorkspaceObjectPersisted,
    resolveTask: async (id) => {
      const object = await i.objectRepository.getObject('task', id)
      return object && object.id === id ? object as TaskRecord : null
    },
    saveManyObjectMutations: i.saveManyObjectMutations,
    patchDraft: i.patchDraft,
  })

  const menus = makeMenuActions({
    clearOpenPanelMenuTimer, setOpenPanelMenu: i.setOpenPanelMenu,
    setWorkspaceTabContextMenu: i.setWorkspaceTabContextMenu,
    setObjectContextMenu: i.setObjectContextMenu,
  })

  const openVaultSearchForText = makeOpenVaultSearchForText({
    setGlobalSearchDraft: i.setGlobalSearchDraft, setGlobalSearchQuery: i.setGlobalSearchQuery,
    setActiveWorkspaceSection: i.setActiveWorkspaceSection, openWorkspaceSection,
  })

  const objectChatActions = makeObjectChatActions({
    vaultPath: i.vaultPath, readModel: i.readModel,
    byId: i.byId,
    setObjectContextMenu: i.setObjectContextMenu,
    setWorkspaceTabContextMenu: i.setWorkspaceTabContextMenu, setObjectChatMenu: i.setObjectChatMenu,
    chatModel: i.selectedModel, restoreChatContextForChat: i.restoreChatContextForChat,
    openChatPanelInNewGroup,
  })

  const { saveProjectRecord, projectPanelRoute } = makeProjectPanelSave({
    workspaceReady: i.workspaceReady, vaultPath: i.vaultPath, sessionVaultId: i.sessionVaultId,
    projectRecords: i.records.project, readModel: i.readModel,
    setObjectSaveErrors: i.setObjectSaveErrors, clearObjectEditorState,
    setObjectFieldDrafts: i.setObjectFieldDrafts, objectFieldDraftsRef: i.objectFieldDraftsRef,
    showAppError: i.showAppError,
    setSelectedObjectId,
    setActiveWorkspaceTabId: i.setActiveWorkspaceTabId,
    setActiveRightWorkspaceTabIds: i.setActiveRightWorkspaceTabIds,
    setFocusedWorkspacePanelId: i.setFocusedWorkspacePanelId,
    setRightWorkspaceTabGroups: i.setRightWorkspaceTabGroups, setWorkspacePanels: i.setWorkspacePanels,
    saveManyObjectMutations: i.saveManyObjectMutations,
    draftField: i.draftField,
    pendingSingleReferenceTargets: i.pendingSingleReferenceTargets,
    patchDraft: i.patchDraft,
    saveObjectMutation: i.saveObjectMutation,
    panelProjectName: personProjectDraftHelpers.panelProjectName,
    projectReferenceLabel: (id) => indexedReferenceLabel(objectReferenceResolutionFor(i.readModelView).forKind('project'), id),
  })

  const renamePerson = makeRenamePerson({
    workspaceReady: i.workspaceReady, vaultPath: i.vaultPath,
    personRecords: i.records.person,
    setObjectSaveErrors: i.setObjectSaveErrors,
    vaultId: i.vaultSettings.vaultId,
    // A person the loaded records do not hold yet is read from its file (READ-3).
    loadPerson: (personId) => personFileRead(i.objectRepository, personId),
    // Write-time questions, answered through the client when the save runs (READ-2: unknown refuses).
    emailHolderId: (email) => resolveReadModelView(i.readModel, (view) => emailHolderIdFromReadModel(view, email)),
    // Random ids: loaded ones skipped as they are drawn, each candidate checked through the client.
    objectIdTaken: loadedObjectIdTaken(i.isWorkspaceObjectPersisted),
    unusedObjectId: unusedObjectIdIn(i.readModel),
    onPersonEmailEntered: (personId, email) => requestPeopleDirectoryLookup({ personId, email, immediate: true }, peopleDirectoryLookupDeps({
      vaultPath: i.vaultPath,
      vaultKey: vaultSettingsKeyFor(i.vaultSettings, i.vaultPath),
      getObject: (kind, id) => i.objectRepository.getObject(kind, id),
      savePerson: savePersonWith(i.saveManyObjectMutations),
    })),
    draftField: i.draftField, showAppError: i.showAppError,
    clearObjectEditorState, clearDraft: i.clearDraft,
    setSelectedObjectId, setActiveWorkspaceTabId: i.setActiveWorkspaceTabId,
    setActiveRightWorkspaceTabIds: i.setActiveRightWorkspaceTabIds,
    setFocusedWorkspacePanelId: i.setFocusedWorkspacePanelId,
    setRightWorkspaceTabGroups: i.setRightWorkspaceTabGroups, setWorkspacePanels: i.setWorkspacePanels,
    saveManyObjectMutations: i.saveManyObjectMutations,
    pendingPeopleArrayPersonTargets: i.pendingPeopleArrayPersonTargets,
    addPeopleToField: peopleArrayActions.addPeopleToField,
    pendingSingleReferenceTargets: i.pendingSingleReferenceTargets,
    patchDraft: i.patchDraft,
  })

  const personPanelRoute = makePersonPanelRoute({ renamePerson, records: i.records.person, draftField: i.draftField })

  const { openRawTextPanel, openRawChatPanel, openRawJsonPanel, openRawFilePanel, openEditableRawFilePanel } = makeRawPanelHelpers({
    sessionVaultId: i.sessionVaultId,
    vaultPath: i.vaultPath, openObjectPanel: openObjectPanel, setWorkspacePanels: i.setWorkspacePanels,
  })

  const objectReferenceRecords = {
    readModel: i.readModelView, records: i.records, tasks: i.records.task, notes: i.records.note,
  }

  const objectReferenceLabel = makeObjectReferenceLabel(objectReferenceRecords)
  const objectReferenceExists = makeObjectReferenceExists(objectReferenceRecords)

  const openObjectHandler = makeOpenObjectReference({
    ...objectReferenceRecords,
    sessionVaultId: i.sessionVaultId,
    openInVault: (vaultId, request) => shell().openInVault(vaultId, request),
    chatRowsFor: (id: string) => queryChatSearchRows(i.readModelView, { search: id }).map((row) => ({ remoteId: row.id, title: row.title, path: row.path })),
    openDay: panelOpeners.openDatePanel, openChat: (chatId, mode) => openChatAction(navActions, chatId, mode),
    openObjectKind: panelOpeners.openObjectKindPanel,
  })

  /** `template`: one of the kind's list create templates (`objectListCreateTemplates`). */
  const objectCreateFromButton = (kind: ObjectKind, mode: WorkspaceOpenMode, name?: string, template?: CreateOptions<'routine'>['template']) => (
    createKindObject(i.kindActions, kind, { mode, ...(name ? { display: name } : {}), ...(template ? { template } : {}) })
  )

  const { actions: navActions, runAppAction } = makeRunAppAction({
    openWorkspaceSection,
    openUtilityPanel: panelOpeners.openUtilityPanel,
    openEvalPanel: panelOpeners.openEvalPanel,
    openBrowserPanel: panelOpeners.openBrowserPanel,
    objectCreateFromButton: (kind: ObjectKind, mode: WorkspaceOpenMode, name?: string, template?: CreateOptions<'routine'>['template']) => { void objectCreateFromButton(kind, mode, name, template) },
    toggleNotifications: i.toggleNotifications,
  })

  const reloadVaultFromDiskImpl = makeReloadVaultFromDisk({
    vaultPath: i.vaultPath, vaultOpsRef: i.vaultOpsRef,
    flushUnsavedData: i.flushUnsavedData, setWorkspaceReady: i.setWorkspaceReady,
  })

  const rawPathForObject = makeRawPathForObject(i.vaultPath)
  const openRawObjectText = makeOpenRawObjectText(openRawTextPanel)

  const { renderPanelFindBar } = makePanelFindHelpers({
    panelFindState: i.panelFindState, setPanelFindState: i.setPanelFindState,
    panelFindInputRefs: i.panelFindInputRefs,
  })

  const renderPanelShell = makeRenderPanelShell({
    renderPanelFindBar,
    renderPanelExpandAction: panelIconHelpers.renderPanelExpandAction,
    setFocusedWorkspacePanelId: i.setFocusedWorkspacePanelId,
  })

  const workspacePanelChrome = makeWorkspacePanelChrome({
    workspaceSectionMeta: i.workspaceSectionMeta, calendarAnchor: i.calendarAnchor, tasks: i.records.task, notes: i.records.note,
    paperById: i.byId.paper, sourceById: i.byId.source, transcriptRecords: i.records.transcript,
    personRecords: i.records.person, projectRecords: i.records.project,
    draftField: i.draftField, personReferenceLabel: i.personReferenceLabel,
    panelPersonName: personProjectDraftHelpers.panelPersonName,
    panelProjectName: personProjectDraftHelpers.panelProjectName,
    objectSummary: (kind: ObjectKind, id: string) => objectSummaryForIdFromReadModel(i.readModelView, kind, id, i.taskListToday),
  })

  const openCalendarDayContextMenu = makeOpenCalendarDayContextMenu({
    workspaceReady: i.workspaceReady, clearOpenPanelMenuTimer,
    setObjectContextMenu: i.setObjectContextMenu,
    setWorkspaceTabContextMenu: i.setWorkspaceTabContextMenu, setOpenPanelMenu: i.setOpenPanelMenu,
    openDatePanel: panelOpeners.openDatePanel,
    taskCreateFromButton: (options: { dueDate?: string }) => { void i.kindActions.task.createObject(options) },
  })

  const chatContextControlsPropsForChat = (chatId: string) => {
    const chatScope = i.chatContextForChat(chatId)
    return buildChatContextControlsProps({
      chatId, workspaceReady: i.workspaceReady, chatExtractionMode: chatScope.chatExtractionMode,
      setChatExtractionMode: chatScope.setChatExtractionMode,
      chatContextPerson: chatScope.chatContextPerson, chatContextPersonId: chatScope.chatContextPersonId,
      setChatContextPersonId: chatScope.setChatContextPersonId,
      chatContextProject: chatScope.chatContextProject, chatContextProjectId: chatScope.chatContextProjectId,
      setChatContextProjectId: chatScope.setChatContextProjectId,
      chatContextTask: chatScope.chatContextTask, chatContextTaskId: chatScope.chatContextTaskId,
      setChatContextTaskId: chatScope.setChatContextTaskId,
      chatContextNote: chatScope.chatContextNote, chatContextNoteId: chatScope.chatContextNoteId,
      setChatContextNoteId: chatScope.setChatContextNoteId,
      chatContextNoteExcerpt: chatScope.chatContextNoteExcerpt,
      setChatContextNoteExcerpt: chatScope.setChatContextNoteExcerpt,
      chatContextTranscript: chatScope.chatContextTranscript, chatContextTranscriptId: chatScope.chatContextTranscriptId,
      setChatContextTranscriptId: chatScope.setChatContextTranscriptId,
      chatContextPage: chatScope.chatContextPage, chatContextPageId: chatScope.chatContextPageId,
      setChatContextPageId: chatScope.setChatContextPageId,
      chatContextSource: chatScope.chatContextSource, chatContextSourceId: chatScope.chatContextSourceId,
      setChatContextSourceId: chatScope.setChatContextSourceId,
      chatContextChatId: chatScope.chatContextChatId, setChatContextChatId: chatScope.setChatContextChatId,
      chatContextChatRow: chatScope.chatContextChatRow, chatContextChatRows: chatScope.chatContextChatRows,
      chatContextDate: chatScope.chatContextDate, setChatContextDate: chatScope.setChatContextDate,
      ...(chatScope.chatContextObjectKind && chatScope.chatContextObjectId ? {
        chatContextObject: resolvedReferenceFromReadModel(i.readModelView, chatScope.chatContextObjectKind, chatScope.chatContextObjectId),
        clearChatContextObject: chatScope.clearChatContextObject,
        openChatContextObject: (reference: ResolvedObjectReference) => openObjectHandler({ kind: reference.kind, id: reference.id }),
      } : {}),
      chatModelIsOverride: chatScope.chatModelIsOverride, chatModel: chatScope.chatModel, selectedModel: i.selectedModel,
      chatAgentRuns: chatScope.chatAgentRuns, setChatAgentRun: chatScope.setChatAgentRun,
      setChatModelKey: chatScope.setChatModelKey, availableModels: i.availableModels,
      modelOptionLabel: i.modelOptionLabel,
      modelReadinessReason: i.modelReadinessReason,
      openModelSetup: (action: ModelSetupAction) => runModelSetupAction(action, () => panelOpeners.openUtilityPanel('settings')),
      contextOptions: chatContextOptionsFromReadModel(referenceSearchesFor(i.readModelView)),
    })
  }

  const listFilterControlsProps = buildListFilterControlsProps({
    listFilterPopover: i.listFilterPopover, setListFilterPopover: i.setListFilterPopover,
    objectListFiltersByKind,
    setObjectListFiltersForKind: i.setObjectListFiltersForKind,
    scopedTaskFiltersByKey: i.scopedTaskFiltersByKey,
    setScopedTaskFiltersForKey: i.setScopedTaskFiltersForKey,
    scopedObjectListFiltersForKey: i.scopedObjectListFiltersForKey,
    setScopedObjectListFiltersForKey: i.setScopedObjectListFiltersForKey,
    scopedSearchFiltersForKey: i.scopedSearchFiltersForKey, setScopedSearchFiltersForKey: i.setScopedSearchFiltersForKey,
    globalSearchFilters: i.globalSearchFilters, setGlobalSearchFilters: i.setGlobalSearchFilters,
    relatedFilters: i.relatedFilters,
    listProjectOptions: i.listProjectOptions, listPersonOptions: i.listPersonOptions,
    listTaskOptions: i.listTaskOptions, listTranscriptOptions: i.listTranscriptOptions,
    listOptionsError: i.listOptionsError,
    taskListProjectOptions: i.taskListProjectOptions,
    taskListAssigneeOptions: i.taskListAssigneeOptions,
    projectRecords: i.records.project,
    personReferenceLabel: i.personReferenceLabel, tasks: i.records.task,
    transcriptRecords: i.records.transcript, projectNameFor: i.projectNameFor,
    teamReferenceLabel: (id: string) => teamReferenceLabel(i.readModelView, id),
    readModel: i.readModelView,
  })

  const dockItemFactoriesDeps: Parameters<typeof makeDockItemFactories>[0] = {
    tasks: i.records.task, projectRecords: i.records.project,
    byId: i.byId,
    readModel: i.sessionView,
    vaultRowScope: i.vaultRowScope,
    rows: i.rows,
    hierarchicalProjectListRows: i.hierarchicalProjectListRows, projectListFilters: objectListFiltersByKind.project,
    objectListFiltersByKind,
    workspaceSearch: i.workspaceSearch, draftField: i.draftField,
    projectTreeCollapsed: i.projectTreeCollapsed, toggleProjectTreeCollapsed: (id) => shell().toggleProjectTreeCollapsed(id),
    currentUserId: i.vaultSettings.currentUserId,
    selectedObjectIds: i.selectedObjectIds, taskListToday: i.taskListToday,
    previewPersonRefs: i.previewPersonRefs, previewPersonNames: i.previewPersonNames,
    projectNameFor: i.projectNameFor,
    projectListMetaItems: listMetaHelpers.projectListMetaItems,
    navActions,
    openObjectKindPanel: panelOpeners.openObjectKindPanel,
  }
  const dockItemFactories = makeDockItemFactories(dockItemFactoriesDeps)

  const panelRenderHelpers = makePanelRenderHelpers({
    workspaceReady: i.workspaceReady, workspaceSectionMeta: i.workspaceSectionMeta,
    workspaceSearch: i.workspaceSearch, updateWorkspaceSearch: i.updateWorkspaceSearch,
    listFilterPopover: i.listFilterPopover, setListFilterPopover: i.setListFilterPopover,
    objectListFiltersByKind,
    globalSearchFiltersAreActive: i.globalSearchFiltersAreActive,
    dock: i.dock, transcription: i.transcription, runAppAction,
    taskDockItem: dockItemFactories.taskDockItem,
    noteRowDockItem: dockItemFactories.noteRowDockItem,
    projectDockItem: dockItemFactories.projectDockItem,
    transcriptDockItem: dockItemFactories.transcriptDockItem,
    taskListToday: i.taskListToday,
    listVaults: i.listVaults,
  })

  const { buildListPanelBody } = makeListBodyBuilders({
    workspaceReady: i.workspaceReady, workspaceSectionMeta: i.workspaceSectionMeta,
    currentUserId: i.vaultSettings.currentUserId,
    workspaceSearch: i.workspaceSearch, updateWorkspaceSearch: i.updateWorkspaceSearch,
    calendarAnchor: i.calendarAnchor, calendarMode: i.calendarMode,
    setCalendarMode: i.setCalendarMode, setCalendarAnchor: i.setCalendarAnchor,
    calendarFilters: i.calendarFilters, updateCalendarFilter: i.updateCalendarFilter,
    calendarEntriesByDate: i.calendarEntriesByDate, filteredCalendarDates: i.filteredCalendarDates,
    calendarTruncatedKinds: i.calendarTruncatedKinds, calendarListAvailability: i.calendarListAvailability,
    // A calendar, search or chats list panel instance's own view, filters and rows (APP-2).
    calendarViewForKey: i.calendarViewForKey, updateCalendarViewForKey: i.updateCalendarViewForKey,
    calendarEntriesFor: (search: string, filters: CalendarFilters, anchor: Date) => calendarEntriesFromReadModel(i.readModelView, { search, filters, range: calendarMonthGridRange(anchor), taskListToday: i.taskListToday, openEntry: i.openCalendarEntry }),
    scopedSearchFiltersForKey: i.scopedSearchFiltersForKey, scopedSearchFiltersAreActiveForKey: i.scopedSearchFiltersAreActiveForKey,
    globalSearchRowsFor: (query: string, filters: GlobalSearchFilters, limit: number) => listGlobalSearchRows({
      sessionView: i.sessionView, primaryView: i.readModelView, listVaults: i.listVaults, query, filters, today: i.taskListToday, currentUserId: i.vaultSettings.currentUserId, limit,
    }),
    openDatePanel: panelOpeners.openDatePanel,
    openCalendarDayContextMenu,
    createFromListTemplate: (kind: ObjectKind, templateId: ObjectListCreateTemplate['id']) => { void objectCreateFromButton(kind, plainClickOpenMode, undefined, templateId) },
    // A tag pill filters its kind's main list to that tag (the filter chip clears it).
    selectListTag: (kind: ObjectKind, tag: string) => {
      // Only the tagged kinds call this (listPanelBodies checks the schema); their filters all have `tag`.
      const setFilters = i.setObjectListFiltersForKind as (kind: ObjectKind, action: (current: { tag?: string }) => { tag?: string }) => void
      setFilters(kind, (current) => ({ ...current, tag }))
    },
    openListSection: (section: WorkspaceSection) => { void runAppAction(AppAction.openList(section, plainClickOpenMode)) },
    globalSearchDraft: i.globalSearchDraft, globalSearchQuery: i.globalSearchQuery,
    globalSearchFilters: i.globalSearchFilters,
    setGlobalSearchDraft: i.setGlobalSearchDraft, setGlobalSearchQuery: i.setGlobalSearchQuery,
    globalSearchRows: i.globalSearchRows, globalSearchAvailability: i.globalSearchAvailability,
    renderPanelShell, renderDockSearch: panelRenderHelpers.renderDockSearch,
    renderListFilterButton: panelRenderHelpers.renderListFilterButton,
    renderDockListControls: panelRenderHelpers.renderDockListControls,
    renderPanelExpandAction: panelIconHelpers.renderPanelExpandAction,
    onSourceFilesDropped: (files, url) => { void captureDroppedFiles(i.kindActions.source, files, url) },
    dock: i.dock, transcription: i.transcription,
    workspacePanels: i.workspacePanels,
    navActions,
    listProjectOptions: i.listProjectOptions,
    readModel: i.readModelView,
    listVaults: i.listVaults,
    vaultRowScope: i.vaultRowScope,
    listPaging: i.listPaging,
    mergedListMore: i.mergedListMore,
    mergedSearchMore: i.mergedSearchMore,
    taskListSearchForKey: i.taskListSearchForKey,
    setTaskListSearchForKey: i.setTaskListSearchForKey,
    scopedTaskFiltersForKey: i.scopedTaskFiltersForKey,
    scopedTaskFiltersAreActiveForKey: i.scopedTaskFiltersAreActiveForKey,
    // A list panel instance's own filters, selection and rows (APP-2).
    scopedObjectListFiltersForKey: i.scopedObjectListFiltersForKey,
    scopedObjectListFiltersAreActiveForKey: i.scopedObjectListFiltersAreActiveForKey,
    listSelectionForKey: i.listSelectionForKey,
    setListSelectionForKey: i.setListSelectionForKey,
    listPanelInstanceFactories: makeListPanelInstanceFactories(dockItemFactoriesDeps, i.draftField),
    objectListFiltersByKind,
    taskListMode: objectListFiltersByKind.task.mode,
    taskListToday: i.taskListToday,
    openTaskPanel: panelOpeners.openTaskPanel,
    mainListAvailability: (section: WorkspaceSection) => {
      const objectKind = objectListKindForSection(section)
      if (objectKind) return readModelListAvailability(i.sessionView, objectKind, { today: i.taskListToday })
      return section === 'chats' ? readModelListAvailability(i.readModelView, 'chat') : 'ready'
    },
    projectNameFor: i.projectNameFor,
    hasUnfilteredMainListItems: (section: WorkspaceSection) => {
      const objectKind = objectListKindForSection(section)
      if (objectKind) return hasReadModelRows(i.sessionView, objectKind, { today: i.taskListToday })
      if (section === 'chats') return hasReadModelRows(i.readModelView, 'chat') || i.workspacePanels.some((panel: WorkspacePanel) => panel.type === 'chat')
      return true
    },
    factories: dockItemFactories,
  })

  return {
    selectedObjectIdActions, setSelectedObjectId, clearSelectedObjectId,
    openPanelMenuHandlers, clearOpenPanelMenuTimer,
    taskDraftActions, taskEditorDraft, updateTaskDraft, setTaskAssigneeDraft,
    personProjectDraftHelpers, chatCreationContext,
    transcriptPanelHelpers, objectStateHelpers, clearObjectEditorState,
    listMetaHelpers, panelIconHelpers, peopleArrayActions,
    panelOpeners, openWorkspaceSection,
    resolveSlashReference, resolveSlashReferenceList,
    openTaskDraft, openTranscriptDraft, createWorkspaceTask,
    taskSuggestionDraftText, updateTranscriptTaskSuggestion, removeTranscriptTaskSuggestion,
    openNamedObjectDraft, saveSystemPromptSetting, reloadOfficialTaskExtractorSetting,
    objectDeleteOps, deleteSeries, removeObjects: removeObjectsBound, deleteGatePorts: gatePorts, runDeleteSet, deleteOperationPorts, archiveTargets, openDeleteLinker, objectPinDeleteActions, taskSnoozeActions, menus, openVaultSearchForText,
    objectChatActions, saveProjectRecord, projectPanelRoute, personPanelRoute, renamePerson,
    openRawTextPanel, openRawChatPanel, openRawJsonPanel, openRawFilePanel, openEditableRawFilePanel,
    objectReferenceLabel, objectReferenceExists, openObjectHandler, objectCreateFromButton, runAppAction, navActions,
    reloadVaultFromDiskImpl, rawPathForObject, openRawObjectText,
    renderPanelFindBar, renderPanelShell, workspacePanelChrome, openCalendarDayContextMenu,
    chatContextControlsPropsForChat, listFilterControlsProps,
    dockItemFactories, panelRenderHelpers, buildListPanelBody,
  }
}

export type AppShellComposites = ReturnType<typeof makeAppShellComposites>

export function bindAppShellComposeRefs(refs: AppShellForwardRefs, comp: AppShellComposites) {
  refs.openObjectChatMenuRef.current = comp.objectChatActions.openObjectChatMenu
  refs.openObjectContextMenuRef.current = comp.menus.openObjectContextMenu
  refs.openObjectContextMenuForTargetsRef.current = comp.menus.openObjectContextMenuForTargets
  refs.openIdPopoverRef.current = comp.panelIconHelpers.openIdPopover
  const s = comp.objectStateHelpers
  refs.editorStatesRef.current = s.editorStates
  refs.notesForTaskInSequenceRef.current = s.notesForTaskInSequence
  refs.nextNoteSequenceForTaskRef.current = s.nextNoteSequenceForTask
  refs.tasksForOrderContextRef.current = s.tasksForOrderContext
  refs.nextTaskSequenceForContextRef.current = s.nextTaskSequenceForContext
}
