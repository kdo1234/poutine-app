import type {
  ObjectKind,
  TaskRecord,
  TranscriptRecord,
  TranscriptTaskSuggestion,
  WorkspaceObject,
} from '../domain/types'
import type { RecordActionsApi } from './contexts/RecordActionsContextTypes'
import type { TaskEditorDraft } from './types'
import type { KindActions } from './kindHooks/kindHooks'
import type { LearnActions } from './buildRecordOrchestrators'
import type { ObjectMutationReport, SaveObjectRequest } from './objectMutationCoordinator'

/**
 * Inputs for assembling the RecordActions API value passed to
 * RecordActionsProvider. Centralizes the bag literal previously inlined in
 * AppShellInner so AppShell no longer carries the per-field plumbing.
 */
export interface BuildRecordActionsInput {
  crud: RecordActionsApi['crud']
  learnActions: LearnActions
  kindActions: KindActions
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  publishLoadedWorkspaceObject: (kind: ObjectKind, object: WorkspaceObject) => void
  invalidateWorkspaceObject: (kind: ObjectKind, objectId: string) => void
  removeJustCreated: RecordActionsApi['removeJustCreated']
  updateTaskDraft: (task: TaskRecord, patch: Partial<TaskEditorDraft>) => void
  snoozeTaskToTomorrow: (id: string) => void
  snoozeTasksToTomorrow: (ids: string[]) => void
  toggleObjectPinned: (kind: ObjectKind, id: string) => void
  toggleObjectArchived: (kind: ObjectKind, id: string) => void
  updateTranscriptTaskSuggestion: (record: TranscriptRecord, index: number, suggestion: TranscriptTaskSuggestion) => void
  removeTranscriptTaskSuggestion: (record: TranscriptRecord, index: number, options?: { persist?: boolean }) => void
}

export function buildRecordActions({
  crud,
  learnActions,
  kindActions,
  saveObjectMutation,
  publishLoadedWorkspaceObject,
  invalidateWorkspaceObject,
  removeJustCreated,
  updateTaskDraft,
  snoozeTaskToTomorrow,
  snoozeTasksToTomorrow,
  toggleObjectPinned,
  toggleObjectArchived,
  updateTranscriptTaskSuggestion,
  removeTranscriptTaskSuggestion,
}: BuildRecordActionsInput): RecordActionsApi {
  return {
    crud,
    saveObjectMutation,
    sourceCaptureFromFiles: kindActions.source.sourceCaptureFromFiles,
    sourceCreateFromFile: kindActions.source.sourceCreateFromFile,
    cardCreateFromCapture: kindActions.card.cardCreateFromCapture,
    cardApplyReview: kindActions.card.cardApplyReview,
    studyMarkKnown: learnActions.studyMarkKnown,
    studyMarkDone: learnActions.studyMarkDone,
    learnEnsureCardsForConcept: learnActions.learnEnsureCardsForConcept,
    learnSaveExplanation: learnActions.learnSaveExplanation,
    learnSaveConfusionNote: learnActions.learnSaveConfusionNote,
    learnEnsureCard: learnActions.learnEnsureCard,
    studySaveNotebook: learnActions.studySaveNotebook,
    studySetUpNext: learnActions.studySetUpNext,
    studySetListened: learnActions.studySetListened,
    learndayAddCounts: learnActions.learndayAddCounts,
    learnpackInstall: learnActions.learnpackInstall,
    personMergePeople: kindActions.person.mergeObjects,
    publishLoadedWorkspaceObject,
    invalidateWorkspaceObject,
    removeJustCreated,
    updateTaskDraft,
    snoozeTaskToTomorrow,
    snoozeTasksToTomorrow,
    toggleObjectPinned,
    toggleObjectArchived,
        updateTranscriptTaskSuggestion,
    taskCreateFromChecklist: kindActions.task.taskCreateFromChecklist,
    createTaskAndRemoveSuggestion: kindActions.task.taskCreateAndRemoveSuggestion,
    removeTranscriptTaskSuggestion,
  }
}
