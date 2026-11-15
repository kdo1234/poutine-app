import { nowIso } from '../domain/dateKeys'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { platformMethod } from '../platform/platformApi'
import { createSourcePageStore, type SourcePageStore, type SourcePageStorePort } from './sourcePageStore'
import { deleteVaultFileNow, writeVaultFileNow } from './vaultFileJobs'
import type { VaultWriteAttribution } from './vaultWritePrecondition'
import { readVaultTextIfPresent } from './vaultFileRead'
import { vaultWriteCoordinatorFor } from './vaultWriteCoordinatorRegistry'

/**
 * The page store in a window (Electron renderer, iOS web view): one coordinator job per operation,
 * each file written through the vault write path (STORE-9); the object write compares against the
 * text the job read, so a write that lost a race is refused, never overwritten (READ-3). The
 * device's Vision recognizer (the platform's `recognizePage`, where it has one) reads every page a
 * create or append saves (D6), so no caller passes one.
 */
/** `attribution` tags every write as an agent run's own (an agent's `store_source`, FR87). */
function windowSourcePagePort(vaultPath: string, attribution: VaultWriteAttribution = {}): SourcePageStorePort {
  const absolute = (path: string) => joinVaultPath(vaultPath, path)
  const recognize = platformMethod('recognizePage')
  return {
    now: nowIso,
    ...(recognize ? { recognize } : {}),
    run: (job) => vaultWriteCoordinatorFor(vaultPath).runJob(vaultPath, () => job({
      readText: (path) => readVaultTextIfPresent(absolute(path)),
      writeText: async (path, text, expected) => {
        await writeVaultFileNow(absolute(path), text, expected === undefined ? attribution : { ...attribution, expectedText: expected })
      },
      writeBytes: async (path, bytes) => {
        await writeVaultFileNow(absolute(path), bytes, attribution)
      },
      deleteFile: async (path) => {
        await deleteVaultFileNow(absolute(path), attribution).catch((error: unknown) => {
          if (!isMissingFileError(error)) throw error
        })
      },
    })),
  }
}

export function windowSourcePageStore(vaultPath: string, attribution: VaultWriteAttribution = {}): SourcePageStore {
  return createSourcePageStore(windowSourcePagePort(vaultPath, attribution))
}
