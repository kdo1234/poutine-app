import type { ReportRecord } from '../../domain/types'
import type { CreateOptions } from '../kindHooks/kindCreators'
import { openDraftRecord } from '../openedDrafts'
import type { ObjectEditorState, WorkspaceOpenMode } from '../types'
import { createBlankReportRecord } from '../../domain/routineCreation'
import { type ObjectMutationReport, type SaveObjectRequest } from '../objectMutationCoordinator'
import type { ShowAppError } from '../../services/vaultFileErrorMessage'

export interface ReportOrchestratorContext {
  workspaceReady: boolean
  /** The vault this save writes, so a delete during a save is not written back (APP-4). */
  sessionVaultId?: string
  reportRecords: ReportRecord[]
  draftField: (key: string, field: string, fallback: unknown) => unknown
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  reportEditorState: (record: ReportRecord) => ObjectEditorState
  openReportPanel: (id: string, mode?: WorkspaceOpenMode) => void
}

export function makeReportOrchestrators(ctx: ReportOrchestratorContext) {
  function reportCreateFromButton(options: CreateOptions<'report'> = {}) {
    if (!ctx.workspaceReady) return
    const mode = options.mode
    const title = options.display?.trim() ?? ''
    const report = createBlankReportRecord()
    openDraftRecord(report, title ? { title } : {}, ctx.patchDrafts, () => ctx.openReportPanel(report.id, mode))
  }


  return { reportCreateFromButton }
}
