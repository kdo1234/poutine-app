import type { RoutineRecord } from '../../domain/types'

/** A routine panel open on a vault other than the primary writes through that vault. */
export type RoutinePanelWriter = (vaultId: string, record: RoutineRecord) => Promise<unknown> | 'missing'

const routinePanelVaults = new Map<string, { vaultId: string; write: RoutinePanelWriter }>()

/** Binds a routine panel to the vault it is open in, with the writer for that vault. No vault id clears it. */
export function bindRoutinePanelVault(routineId: string, vaultId: string | undefined, write?: RoutinePanelWriter) {
  if (!routineId) return
  if (!vaultId) {
    routinePanelVaults.delete(routineId)
    return
  }
  routinePanelVaults.set(routineId, { vaultId, write: write ?? (() => 'missing') })
}

export function routinePanelVaultBinding(routineId: string) { return routinePanelVaults.get(routineId) }
