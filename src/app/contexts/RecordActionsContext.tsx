import { useMemo, type ReactNode } from 'react'
import { RecordActionsInnerProvider } from './RecordActionsContextHooks'
import type { RecordActionsApi } from './RecordActionsContextTypes'

/**
 * Single RecordActions provider rendered inside AppShellInner. Receives the
 * closure-dependent orchestrators as props and exposes them via context.
 */
export interface RecordActionsProviderProps extends RecordActionsApi {
  children: ReactNode
}

export function RecordActionsProvider({ children, ...helpers }: RecordActionsProviderProps) {
  const value = useMemo<RecordActionsApi>(() => ({
    ...helpers,
  // Context value identity is intentionally keyed to the explicit helper props below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [
    helpers.crud,
    helpers.saveObjectMutation,
    helpers.sourceCaptureFromFiles,
    helpers.sourceCreateFromFile,
    helpers.cardCreateFromCapture,
    helpers.cardApplyReview,
    helpers.studyMarkKnown,
    helpers.studyMarkDone,
    helpers.learnEnsureCardsForConcept,
    helpers.learnSaveExplanation,
    helpers.learnSaveConfusionNote,
    helpers.learnEnsureCard,
    helpers.studySaveNotebook,
    helpers.studySetUpNext,
    helpers.studySetListened,
    helpers.learndayAddCounts,
    helpers.learnpackInstall,
    helpers.personMergePeople,
    helpers.publishLoadedWorkspaceObject,
    helpers.invalidateWorkspaceObject,
    helpers.removeJustCreated,
    helpers.updateTaskDraft,
    helpers.snoozeTaskToTomorrow,
    helpers.snoozeTasksToTomorrow,
    helpers.toggleObjectPinned,
    helpers.toggleObjectArchived,
    helpers.updateTranscriptTaskSuggestion,
    helpers.taskCreateFromChecklist,
    helpers.createTaskAndRemoveSuggestion,
    helpers.removeTranscriptTaskSuggestion,
  ])
  return <RecordActionsInnerProvider value={value}>{children}</RecordActionsInnerProvider>
}
