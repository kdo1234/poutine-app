import type { RoutineInputPreview, RoutineRunNowOutcome, RoutineService } from '../services/routineService'

/**
 * The routine panel's handle on this window's schedulers: each mounted vault's
 * routine (`useVaultBackgroundServices`) registers its `runNow` under the vault's
 * root, and the panel's "Run
 * now" button calls `runRoutineNow`. Keeps the panel free of routine wiring
 * (no prop threading through the app shell).
 */
export type RoutineRunNowResult = RoutineRunNowOutcome | { status: 'unavailable' }

type RoutineRunHandle = Pick<RoutineService, 'runNow' | 'previewInput'>

const runnerByVault = new Map<string, RoutineRunHandle>()

export function registerRoutineRunNow(vaultPath: string, runner: RoutineRunHandle): () => void {
  runnerByVault.set(vaultPath, runner)
  return () => {
    if (runnerByVault.get(vaultPath) === runner) runnerByVault.delete(vaultPath)
  }
}

/** Run the routine now on this device: the panel's Test run (`test`) or chat's run_routine (`chat`). */
export async function runRoutineNow(vaultPath: string, routineId: string, trigger: 'test' | 'chat' = 'test'): Promise<RoutineRunNowResult> {
  const runner = runnerByVault.get(vaultPath)
  return runner ? runner.runNow(routineId, trigger) : { status: 'unavailable' }
}

/** The exact input a run would send now (the panel's Preview); null when this window runs no routines for the vault. */
export async function previewRoutineInput(vaultPath: string, routineId: string): Promise<RoutineInputPreview | null> {
  return await runnerByVault.get(vaultPath)?.previewInput(routineId) ?? null
}
