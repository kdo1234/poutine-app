import type { ObjectKind, ObjectKindRecordMap } from '../../domain/types'
import type { CreateOptions } from '../kindHooks/kindCreators'
import { openDraftRecord } from '../openedDrafts'
import type { WorkspaceOpenMode } from '../types'
import { objectSchemas } from '../../domain/objectSchemas'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { ObjectMutationReport, SaveObjectRequest } from '../objectMutationCoordinator'
import type { ShowAppError } from '../../services/vaultFileErrorMessage'
import { runKindSave, type KindSaveSpec } from './kindSave'
import { defaultKindSaveSpec } from './kindSaveSpec'

/**
 * Generic create/save orchestrators for schema-driven kinds. A kind with no
 * bespoke orchestrator delegates here; a kind that needs its own names that
 * module in the descriptor's [code] table.
 */
export interface SchemaKindOrchestratorContext<K extends ObjectKind> {
  workspaceReady: boolean
  records: ReadonlyArray<ObjectKindRecordMap[K]>
  draftField: (key: string, field: string, fallback: unknown) => unknown
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  openPanel: (id: string, mode?: WorkspaceOpenMode) => void
  sessionVaultId?: string
}

export function makeSchemaKindOrchestrators<K extends ObjectKind>(kind: K, ctx: SchemaKindOrchestratorContext<K>, spec: KindSaveSpec<K> = defaultKindSaveSpec(kind, { records: ctx.records, draftField: ctx.draftField })) {
  function createFromButton(options?: CreateOptions<K>) {
    if (!ctx.workspaceReady) return
    const mode = options?.mode
    const display = options?.display?.trim() ?? ''
    const displayField = objectSchemas[kind].displayField
    const record = createBlankObjectRecord(kind)
    openDraftRecord(record, display ? { [displayField]: display } : {}, ctx.patchDrafts, () => ctx.openPanel(record.id, mode))
  }

  function draftSave(record: ObjectKindRecordMap[K]) {
    return runKindSave<K>(spec, record, { workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.records, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })
  }

  return { createFromButton, draftSave }
}
