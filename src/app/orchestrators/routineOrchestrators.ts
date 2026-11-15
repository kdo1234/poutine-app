import type { RoutineRecord } from '../../domain/types'
import type { CreateOptions } from '../kindHooks/kindCreators'
import { openDraftRecord } from '../openedDrafts'
import type { ObjectEditorState, WorkspaceOpenMode } from '../types'
import { createBlankRoutineRecord, createDailyBriefingRoutineRecord } from '../../domain/routineCreation'
import { routineDefaultRunsOnDeviceId } from '../routineLocalDevice'
import type { ObjectMutationReport, SaveObjectRequest } from '../objectMutationCoordinator'
import type { ShowAppError } from '../../services/vaultFileErrorMessage'

export interface RoutineOrchestratorContext {
  workspaceReady: boolean
  routineRecords: RoutineRecord[]
  draftField: (key: string, field: string, fallback: unknown) => unknown
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  routineEditorState: (record: RoutineRecord) => ObjectEditorState
  openRoutinePanel: (id: string, mode?: WorkspaceOpenMode) => void
  /** This device's routine id; new routines run here by default. */
  localDeviceId?: () => string
  sessionVaultId?: string
}

export function makeRoutineOrchestrators(ctx: RoutineOrchestratorContext) {
  function routineCreateFromButton(options: CreateOptions<'routine'> = {}) {
    if (!ctx.workspaceReady) return
    const runsOnDeviceId = (ctx.localDeviceId ?? routineDefaultRunsOnDeviceId)()
    const typedName = options.display?.trim()
    // A typed name stays the routine name. The 5 AM briefing is a different
    // name, so it is used only when the caller did not type one.
    const routine = options.template === 'daily-briefing' && !typedName
      ? createDailyBriefingRoutineRecord({ runsOnDeviceId })
      : createBlankRoutineRecord({ runsOnDeviceId })
    openDraftRecord(routine, typedName ? { name: typedName } : {}, ctx.patchDrafts, () => ctx.openRoutinePanel(routine.id, options.mode))
  }


  return { routineCreateFromButton }
}
