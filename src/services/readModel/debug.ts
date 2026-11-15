import { readModelSchemaVersion } from './version'
import type { ReadModelCounters, ReadModelStatus } from './types'

const initialCounters: ReadModelCounters = {
  fallbackAttemptCount: 0,
  broadScanAttemptCount: 0,
  rebuildCount: 0,
  scopedReindexCount: 0,
}

const countersByVaultPath = new Map<string, ReadModelCounters>()

export function readModelCounters(vaultPath: string): ReadModelCounters {
  const existing = countersByVaultPath.get(vaultPath)
  if (existing) return { ...existing }
  return { ...initialCounters }
}

export function resetReadModelCounters(vaultPath: string) {
  countersByVaultPath.delete(vaultPath)
}

export function readModelStatus(vaultPath: string, patch: Partial<Omit<ReadModelStatus, 'vaultPath' | 'schemaVersion' | 'counters'>> = {}): ReadModelStatus {
  return {
    vaultPath,
    schemaVersion: readModelSchemaVersion,
    stale: false,
    ready: true,
    counters: readModelCounters(vaultPath),
    ...patch,
  }
}
