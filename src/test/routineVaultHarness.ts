import { relativeVaultMutationPath } from '../../electron/vaultRelativePath'
import { createVaultBackgroundPorts, type VaultBackgroundPorts } from '../app/vaultBackgroundPorts'
import { loadRoutineRecurringChainHeads, routineRecurringOccurrenceTaken } from '../app/routineReadModel'
import type { TaskRecord } from '../domain/types'
import type { ReadModelReader } from '../services/readModel/client/types'
import type { RoutineServiceDeps } from '../services/routineService'
import { createVaultWriteCoordinator } from '../services/vaultWriteCoordinator'
import { testReadModelReader } from './readModelTestClient'
import type { TestVault } from './testVaultFactory'

/**
 * A routine wired like the app's (src/app/routineRuntime.ts) over a real test vault: its
 * ports write through a vault write coordinator to the vault's files, and its read model is a
 * real SQLite index built from those files (TEST-4) — `reindex()` rebuilds it, as the device
 * index owner would after the writes.
 */
export function routineVaultHarness(vault: TestVault, options: { mounted?: () => boolean; chainHeadPageLimit?: number } = {}) {
  let current: ReadModelReader = testReadModelReader(null)
  const reader: ReadModelReader = {
    get scope() { return current.scope },
    query: (op, args, queryOptions) => current.query(op, args, queryOptions),
    withScope: () => reader,
  }
  const ports: VaultBackgroundPorts = createVaultBackgroundPorts({
    runtime: { vaultId: 'vault_test', path: vault.root, writeCoordinator: createVaultWriteCoordinator() },
    reader,
    isMounted: options.mounted ?? (() => true),
  })
  const deps: Pick<RoutineServiceDeps, 'stillMounted' | 'loadRecurringChainHeads' | 'readTask' | 'taskFilePresent' | 'recurringOccurrenceTaken' | 'hasRunReport' | 'saveObject' | 'patchObject'> = {
    stillMounted: ports.isMounted,
    loadRecurringChainHeads: (today) => loadRoutineRecurringChainHeads(ports.reader, today, options.chainHeadPageLimit),
    readTask: async (id) => (await ports.readObject('task', id)) as TaskRecord | null,
    taskFilePresent: (id) => ports.objectFilePresence('task', id),
    recurringOccurrenceTaken: (rootId, date) => routineRecurringOccurrenceTaken(ports.reader, rootId, date),
    hasRunReport: (_routineId, reportId) => ports.objectFilePresence('report', reportId),
    saveObject: (kind, object, saveOptions) => ports.saveObject(kind, object, saveOptions),
    patchObject: (kind, id, patch) => ports.patchObject(kind, id, patch),
  }
  return {
    ports,
    deps,
    async reindex() {
      current = testReadModelReader((await vault.rebuildIndex({ writeIndex: () => false })).index)
    },
    taskIds: () => vault.listFiles().map((file) => relativeVaultMutationPath(vault.root, file.path)).filter((path) => path.startsWith('task/')).map((path) => path.slice('task/'.length).replace(/\.toml$/u, '')).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)),
  }
}

/** The recurring-task deps of a routine with no recurring tasks. */
export const noRecurringChains: Pick<RoutineServiceDeps, 'loadRecurringChainHeads' | 'readTask' | 'taskFilePresent' | 'recurringOccurrenceTaken'> = {
  loadRecurringChainHeads: () => [],
  readTask: async () => null,
  taskFilePresent: async () => false,
  recurringOccurrenceTaken: async () => false,
}
