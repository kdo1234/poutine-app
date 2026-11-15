import { isObjectKind } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import type { BackgroundJob, TaskEvalViewerTab } from './types'
import { isActiveBackgroundJob, isTaskEvalJobType, jobTypeCanResume, jobTypeCanStop } from './backgroundJobKinds'

/** The object a panel id names (`<kind>:<objectId>`), or null for any other panel id. */
export function objectReferenceFromPanelId(panelId: string | undefined): { kind: ObjectKind; id: string } | null {
  if (!panelId) return null
  const separator = panelId.indexOf(':')
  if (separator <= 0) return null
  const kind = panelId.slice(0, separator)
  const id = panelId.slice(separator + 1)
  return isObjectKind(kind) && id ? { kind, id } : null
}

export interface OpenBackgroundJobTabDeps {
  taskEval: {
    loadTaskEvalPairsFile: (path: string, openAfterLoad?: boolean, target?: 'pairs' | 'eval') => Promise<unknown>
    loadTaskEvalModelComparisonFile: (path: string, openAfterLoad?: boolean) => Promise<unknown>
    loadTaskEvalIterationsFile: (path: string, openAfterLoad?: boolean) => Promise<unknown>
    syncTaskEvalStatusFromJob: (phase: TaskEvalViewerTab, filePath?: string) => void
  }
  /** Opens an object panel (a schedule job's report, by its source panel id). */
  openObject: (kind: ObjectKind, id: string) => void
  /** Whether a panel is still open (a job's source tab may have been closed). */
  isPanelOpen: (panelId: string) => boolean
  /** The placement owner: an open tab is brought forward where it is. */
  arrangeWorkspacePanelTab: (panelId: string) => void
}

export { isActiveBackgroundJob }

/** The controls a job row offers (A8): Stop only for a type that can stop, enabled while the job runs and is not already stopping; Continue only for a paused job of a type that can continue. */
export function jobControls(job: Pick<BackgroundJob, 'type' | 'phase'>): { showStop: boolean; stopEnabled: boolean; showContinue: boolean } {
  return {
    showStop: jobTypeCanStop(job.type),
    stopEnabled: jobTypeCanStop(job.type) && isActiveBackgroundJob(job) && job.phase !== 'stopping',
    showContinue: job.phase === 'paused' && jobTypeCanResume(job.type),
  }
}

/**
 * Opens what a background job's row points at (APP-1: out of the app shell): an eval
 * job's result file, a schedule run's object (its source panel, `report:<id>`), or the
 * tab the job started from.
 */
export async function openBackgroundJobTab(job: BackgroundJob, deps: OpenBackgroundJobTabDeps) {
  if (job.filePath && isTaskEvalJobType(job.type)) {
    if (job.type === 'pairs') await deps.taskEval.loadTaskEvalPairsFile(job.filePath, true, 'pairs')
    else if (job.type === 'model-comparison') await deps.taskEval.loadTaskEvalModelComparisonFile(job.filePath, true)
    else await deps.taskEval.loadTaskEvalIterationsFile(job.filePath, true)
    deps.taskEval.syncTaskEvalStatusFromJob(job.type, job.filePath)
    return
  }
  const sourceObject = job.type === 'routine' || job.type === 'transcription' ? objectReferenceFromPanelId(job.sourceTabId) : null
  if (sourceObject) {
    deps.openObject(sourceObject.kind, sourceObject.id)
    return
  }
  // The source tab opens through the placement owner, and only while it is open: a closed one
  // would leave an empty group behind.
  if (job.sourceTabId && deps.isPanelOpen(job.sourceTabId)) deps.arrangeWorkspacePanelTab(job.sourceTabId)
}
