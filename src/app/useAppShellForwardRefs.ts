import { useCallback, useRef, type MouseEvent } from 'react'
import type { NoteRecord, ObjectKind, TaskRecord, WorkspaceObject } from '../domain/types'
import type { TaskOrderContext } from './useObjectDragAndDrop'
import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectEditorState } from './types'
import type { EditorStates } from './objectStateHelperDeps'
import type { DockListItem, ObjectContextMenuOpenOptions, ObjectContextMenuTarget, ObjectLinkTarget, ObjectMenuOpenEvent, WorkspaceOpenMode, TaskEvalViewerTab, WorkspacePanel } from './types'
import type { KindActions } from './kindHooks/kindHooks'
import { makeUnreconciledObjectMutationReport, type ObjectMutationCoordinator, type ObjectMutationReport, type ObjectMutationSource, type SaveManyRequest, type SaveObjectRequest } from './objectMutationCoordinator'
import type { VaultOpsHandle } from './vaultOpsHandle'
import { plainClickOpenMode } from './openModeForClick'
import type { CallOfficialTaskExtractorReturn } from './useAiTaskHelpers'
import type { ModelInvocationSource } from '../services/modelInvocationTracking'

type CallOfficialTaskExtractor = (source: ModelInvocationSource, messageId: string, input: string, currentDate: string, abortSignal?: AbortSignal) => Promise<CallOfficialTaskExtractorReturn>

/**
 * Forward refs + small forwarder lambdas relocated from AppShellInner during
 * wave 10. These are mutated later in the same component once the real impls
 * bind; callers that fire before the bind go through the ref shims so call
 * order matches the pre-extraction code exactly.
 */
export function useAppShellForwardRefs() {
  const vaultOpsRef = useRef<VaultOpsHandle | null>(null)
  const kindActionsRef = useRef<KindActions | null>(null)


  const retargetEvalPanelRef = useRef<(evalTab: TaskEvalViewerTab, filePath: string, sourcePanelId?: string) => void>(() => undefined)
  const retargetEvalPanel = (evalTab: TaskEvalViewerTab, filePath: string, sourcePanelId?: string) => retargetEvalPanelRef.current(evalTab, filePath, sourcePanelId)

  const openObjectContextMenuRef = useRef<(event: ObjectMenuOpenEvent, item: DockListItem, options?: ObjectContextMenuOpenOptions) => void>(() => undefined)
  const openObjectContextMenu = (event: ObjectMenuOpenEvent, item: DockListItem, options?: ObjectContextMenuOpenOptions) => openObjectContextMenuRef.current(event, item, options)
  // A link's menu is the object's context menu, its open rows running the link's own opener (stable: it reads the ref).
  const openObjectLinkMenu = useCallback((event: ObjectMenuOpenEvent, target: ObjectLinkTarget, open: (mode: WorkspaceOpenMode) => void) => {
    openObjectContextMenuRef.current(event, { ...target, onClick: () => open(plainClickOpenMode), onOpenWithMode: open })
  }, [])

  const openObjectContextMenuForTargetsRef = useRef<(event: MouseEvent, item: DockListItem, targets: ObjectContextMenuTarget[], options?: ObjectContextMenuOpenOptions) => void>(() => undefined)
  const openObjectContextMenuForTargets = (event: MouseEvent, item: DockListItem, targets: ObjectContextMenuTarget[], options?: ObjectContextMenuOpenOptions) => openObjectContextMenuForTargetsRef.current(event, item, targets, options)


  const availablePersonReferenceOptionsRef = useRef<(values: readonly string[]) => string[]>(() => [])

  const openIdPopoverRef = useRef<(event: MouseEvent<HTMLButtonElement>, label: string, value: string) => void>(() => undefined)

  const openObjectChatMenuRef = useRef<(event: MouseEvent<HTMLButtonElement>, kind: ObjectKind | 'chat' | 'day', id: string, title: string) => Promise<void>>(() => Promise.resolve())
  const openObjectChatMenuForwarded = (event: MouseEvent<HTMLButtonElement>, kind: ObjectKind | 'chat' | 'day', id: string, title: string) => openObjectChatMenuRef.current(event, kind, id, title)

  const queryPersonToolForEvalRef = useRef<(query: string) => unknown>(() => undefined)
  const queryPersonToolForEval = (query: string) => queryPersonToolForEvalRef.current(query)

  const taskEvalAssigneeContextRef = useRef<() => string>(() => '')
  const taskEvalAssigneeContext = () => taskEvalAssigneeContextRef.current()

  const taskEvalPeopleToolContextRef = useRef<(template: string, query?: string, currentDate?: string) => string>(() => '')
  const taskEvalPeopleToolContext = (template: string, query?: string, currentDate?: string) => taskEvalPeopleToolContextRef.current(template, query, currentDate)

  const callOfficialTaskExtractorRef = useRef<CallOfficialTaskExtractor>(() => Promise.reject(new Error('The task extractor is not ready yet.')))
  const callOfficialTaskExtractor = (source: ModelInvocationSource, messageId: string, input: string, currentDate: string, abortSignal?: AbortSignal) => callOfficialTaskExtractorRef.current(source, messageId, input, currentDate, abortSignal)

  const workspacePanelTitleRef = useRef<(panel: WorkspacePanel) => string | undefined>(() => '')
  const workspacePanelTitleForwarded = (panel: WorkspacePanel) => workspacePanelTitleRef.current(panel)

  const objectMutationCoordinatorRef = useRef<ObjectMutationCoordinator | null>(null)
  const saveObjectMutation = (request: SaveObjectRequest): Promise<ObjectMutationReport> => {
    const coordinator = objectMutationCoordinatorRef.current
    if (!coordinator) {
      return Promise.resolve(makeUnreconciledObjectMutationReport([request.object.id]))
    }
    return coordinator.save(request)
  }
  const saveManyObjectMutations = (request: SaveManyRequest): Promise<ObjectMutationReport> => {
    const coordinator = objectMutationCoordinatorRef.current
    if (!coordinator) {
      return Promise.resolve(makeUnreconciledObjectMutationReport(request.mutations.map((mutation) => mutation.object.id)))
    }
    return coordinator.saveMany(request)
  }
  const publishLoadedWorkspaceObject = (kind: ObjectKind, object: WorkspaceObject): ObjectMutationReport => {
    const coordinator = objectMutationCoordinatorRef.current
    if (!coordinator) {
      return makeUnreconciledObjectMutationReport([object.id])
    }
    return coordinator.publishLoadedObject({ kind, object, source: 'lazy-load' })
  }
  const invalidateWorkspaceObject = (kind: ObjectKind, objectId: string, source: ObjectMutationSource = 'manual-save'): ObjectMutationReport => {
    const coordinator = objectMutationCoordinatorRef.current
    if (!coordinator) {
      return makeUnreconciledObjectMutationReport([objectId])
    }
    return coordinator.invalidateObject({ kind, id: objectId, source })
  }
  const discardUnsavedWorkspaceObject = (kind: ObjectKind, objectId: string): ObjectMutationReport => {
    const coordinator = objectMutationCoordinatorRef.current
    if (!coordinator) {
      return makeUnreconciledObjectMutationReport([objectId])
    }
    return coordinator.discardUnsaved({ kind, id: objectId, source: 'manual-save' })
  }


  const editorStatesRef = useRef<EditorStates | null>(null)
  // New on every render, like the 15 lambdas this replaces: the bridge memos in VaultDraftsContext depend on it, so a
  // read-model change re-renders the panels that show dirty and valid. Don't memoize this.
  const editorStates = Object.fromEntries(objectKinds.map((kind) => [
    kind,
    (arg: unknown) => (editorStatesRef.current?.[kind] as ((arg: unknown) => ObjectEditorState) | undefined)?.(arg) ?? { dirty: false, valid: false },
  ])) as EditorStates

  const nextTaskSequenceForContextRef = useRef<(context: TaskOrderContext, excludedTaskId?: string) => Promise<number>>(() => Promise.resolve(1))
  const nextTaskSequenceForContext = (context: TaskOrderContext, excludedTaskId?: string) => nextTaskSequenceForContextRef.current(context, excludedTaskId)

  const nextNoteSequenceForTaskRef = useRef<(taskId: string, excludedNoteId?: string) => Promise<number>>(() => Promise.resolve(1))
  const nextNoteSequenceForTask = (taskId: string, excludedNoteId?: string) => nextNoteSequenceForTaskRef.current(taskId, excludedNoteId)

  const tasksForOrderContextRef = useRef<(context: TaskOrderContext, sourceTasks?: TaskRecord[]) => Promise<TaskRecord[]>>(() => Promise.resolve([]))
  const tasksForOrderContext = (context: TaskOrderContext, sourceTasks?: TaskRecord[]) => tasksForOrderContextRef.current(context, sourceTasks)

  const notesForTaskInSequenceRef = useRef<(taskId: string, sourceNotes?: NoteRecord[]) => Promise<NoteRecord[]>>(() => Promise.resolve([]))
  const notesForTaskInSequence = (taskId: string, sourceNotes?: NoteRecord[]) => notesForTaskInSequenceRef.current(taskId, sourceNotes)

  return {
    vaultOpsRef, kindActionsRef,
    retargetEvalPanelRef, retargetEvalPanel,
    openObjectContextMenuRef, openObjectContextMenu, openObjectLinkMenu,
    openObjectContextMenuForTargetsRef, openObjectContextMenuForTargets,
   
    availablePersonReferenceOptionsRef,
    openIdPopoverRef,
    openObjectChatMenuRef, openObjectChatMenuForwarded,
    queryPersonToolForEvalRef, queryPersonToolForEval,
    taskEvalAssigneeContextRef, taskEvalAssigneeContext,
    taskEvalPeopleToolContextRef, taskEvalPeopleToolContext,
    callOfficialTaskExtractorRef, callOfficialTaskExtractor,
    workspacePanelTitleRef, workspacePanelTitleForwarded,
    objectMutationCoordinatorRef, saveObjectMutation, saveManyObjectMutations,
    publishLoadedWorkspaceObject, invalidateWorkspaceObject, discardUnsavedWorkspaceObject,
    editorStatesRef, editorStates,
    nextTaskSequenceForContextRef, nextTaskSequenceForContext,
    nextNoteSequenceForTaskRef, nextNoteSequenceForTask,
    tasksForOrderContextRef, tasksForOrderContext,
    notesForTaskInSequenceRef, notesForTaskInSequence,
  }
}

export type AppShellForwardRefs = ReturnType<typeof useAppShellForwardRefs>
