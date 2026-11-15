import type { ComponentProps } from 'react'
import type { ListFilterControls } from '../components/ListFilterControls'
import type { ChatContextControlsProps } from '../components/ChatContextControls'
import type { WorkspaceTabsDeps, WorkspaceOverlayMenusDeps } from '../components/appShellHooks'
import type { useTaskEval } from '../eval/useTaskEval'
import type {
  ProjectRecord, TaskRecord, TranscriptRecord,
} from '../domain/types'
import { listProjectReferenceLabelResolver, listTaskReferenceLabelResolver, listTranscriptReferenceLabelResolver } from './listReferenceResolvers'
import type { ObjectReferenceResolutionSource } from './objectReferenceResolution'

type ListFilterControlsProps = ComponentProps<typeof ListFilterControls>

/* ────────────────────────────────────────────────────────────────────────── */
/* chatContextControlsProps                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

/** Identity-shape builder. Splits the inline literal out of AppShell. */
export function buildChatContextControlsProps(inputs: ChatContextControlsProps): ChatContextControlsProps {
  return inputs
}

/* ────────────────────────────────────────────────────────────────────────── */
/* listFilterControlsProps                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

interface ListFilterControlsInputs {
  listFilterPopover: ListFilterControlsProps['popover']
  setListFilterPopover: (next: ListFilterControlsProps['popover']) => void
  objectListFiltersByKind: ListFilterControlsProps['objectListFiltersByKind']
  setObjectListFiltersForKind: ListFilterControlsProps['setObjectListFiltersForKind']
  scopedTaskFiltersByKey: NonNullable<ListFilterControlsProps['scopedTaskFiltersByKey']>
  setScopedTaskFiltersForKey: NonNullable<ListFilterControlsProps['setScopedTaskFiltersForKey']>
  scopedObjectListFiltersForKey?: ListFilterControlsProps['scopedObjectListFiltersForKey']
  setScopedObjectListFiltersForKey?: ListFilterControlsProps['setScopedObjectListFiltersForKey']
  scopedSearchFiltersForKey?: ListFilterControlsProps['scopedSearchFiltersForKey']
  setScopedSearchFiltersForKey?: ListFilterControlsProps['setScopedSearchFiltersForKey']
  globalSearchFilters: ListFilterControlsProps['globalSearchFilters']
  setGlobalSearchFilters: ListFilterControlsProps['setGlobalSearchFilters']
  relatedFilters: ListFilterControlsProps['relatedFilters']
  listProjectOptions: string[]
  listPersonOptions: string[]
  listTaskOptions: string[]
  listTranscriptOptions: string[]
  listOptionsError: string
  taskListProjectOptions: string[]
  taskListAssigneeOptions: string[]
  projectRecords: ProjectRecord[]
  personReferenceLabel: (id: string) => string
  tasks: TaskRecord[]
  transcriptRecords: TranscriptRecord[]
  projectNameFor: (id: string) => string
  teamReferenceLabel?: (id: string) => string
  /** The vault read model: select labels resolve over the whole vault (READ-1). */
  readModel?: ObjectReferenceResolutionSource
}

export function buildListFilterControlsProps(inputs: ListFilterControlsInputs): ListFilterControlsProps {
  const {
    listFilterPopover, setListFilterPopover,
    projectRecords, personReferenceLabel, tasks, transcriptRecords, projectNameFor, relatedFilters, teamReferenceLabel, readModel,
    ...rest
  } = inputs
  return {
    popover: listFilterPopover,
    onClose: () => setListFilterPopover(null),
    relatedFilters,
    ...rest,
    projectSelectLabel: listProjectReferenceLabelResolver(readModel, projectRecords),
    personLabel: personReferenceLabel,
    ...(teamReferenceLabel ? { teamLabel: teamReferenceLabel } : {}),
    taskSelectLabel: listTaskReferenceLabelResolver(readModel, tasks),
    transcriptSelectLabel: listTranscriptReferenceLabelResolver(readModel, transcriptRecords),
    taskListProjectLabel: projectNameFor,
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* ActiveChatPanelDeps                                                        */
/* ────────────────────────────────────────────────────────────────────────── */

/* ────────────────────────────────────────────────────────────────────────── */
/* WorkspaceTabsDeps                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

type WorkspaceTabsInputs =
  Omit<WorkspaceTabsDeps, 'hydrateTaskEvalPanel'>
  & {
    taskEval: ReturnType<typeof useTaskEval>
  }

export function buildWorkspaceTabsDeps(inputs: WorkspaceTabsInputs): WorkspaceTabsDeps {
  const { taskEval, ...rest } = inputs
  return {
    ...rest,
    hydrateTaskEvalPanel: taskEval.hydrateTaskEvalPanel,
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* WorkspaceOverlayMenusDeps                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

/** Identity-shape builder. Splits the inline literal out of AppShell. */
export function buildWorkspaceOverlayMenusDeps(inputs: WorkspaceOverlayMenusDeps): WorkspaceOverlayMenusDeps {
  return inputs
}
