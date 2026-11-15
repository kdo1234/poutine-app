import { userFacingError } from '../../domain/errorText/errorCore'
import { appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import type { RoutineRecord } from '../../domain/types'
import type { KindSaveHooks } from './kindSaveHooks'
import type { ObjectEditorState } from '../types'

export type RoutineSaveHookContext = {
  routineEditorState: (record: RoutineRecord) => ObjectEditorState
  /** The second vault a routine panel writes, when it was opened from one. */
  routinePanelVaultBinding: (routineId: string) => { vaultId: string; write: (vaultId: string, record: RoutineRecord) => Promise<unknown> | 'missing' } | undefined
}

export const routineSaveHooks = {
  isValid: (record, ctx) => ctx.routineEditorState(record).valid,
  // Turning it on stamps enabledAt: a routine never catches up a slot from before (LR2).
  prepareSave: (saved, { existing, record, updatedAt }) =>
    saved.enabled && !(existing ?? record).enabled ? { ...saved, enabledAt: updatedAt } : saved,
  writeTarget: (saved, ctx) => {
    const bound = ctx.routinePanelVaultBinding(saved.id)
    return bound ? (record) => bound.write(bound.vaultId, record) : 'default'
  },
  saveErrorEntry: (path, error) => appErrorDetailEntry(path, userFacingError(error, { action: 'save the routine' })),
} satisfies KindSaveHooks<'routine', RoutineSaveHookContext>
