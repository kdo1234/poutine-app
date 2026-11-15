import { compareCodePoints } from '../domain/compareCodePoints'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { corePlatformApi } from '../platform/platformApi'
import { readVaultTextIfPresent } from '../services/vaultFileRead'
import { deleteOperationTrashRoot, type DeleteOperationPorts } from './objectDeleteOperation'

const maxHeldDepth = 32

/** The operation on the app's platform: one vault's write queue, by vault-relative path. */
export function appDeleteOperationPorts(root: string, reindex: DeleteOperationPorts['reindex']): DeleteOperationPorts {
  const need = <T>(method: T | undefined): T => {
    if (!method) throw new Error('Vault API is unavailable.')
    return method
  }
  return {
    batch: (ops) => need(corePlatformApi()?.fileBatch)(root, [...ops]),
    exists: (path) => need(corePlatformApi()?.pathExists)(joinVaultPath(root, path)),
    readText: (path) => readVaultTextIfPresent(joinVaultPath(root, path)),
    listTrashFolders: async () => {
      const entries = await need(corePlatformApi()?.listDirectory)(root, deleteOperationTrashRoot)
      return entries.filter((entry) => entry.directory).map((entry) => entry.name)
    },
    listHeldFiles: async (trashDir) => {
      const listDirectory = need(corePlatformApi()?.listDirectory)
      const movedRoot = joinVaultPath(trashDir, 'moved')
      const held: string[] = []
      const pending = [{ path: movedRoot, depth: 0 }]
      for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        // A vault path is a few levels deep; a listing that keeps answering with a directory must end, not freeze the app.
        if (next.depth > maxHeldDepth) throw new Error('The delete undo folder is nested too deeply to list.')
        for (const entry of await listDirectory(root, next.path)) {
          const path = joinVaultPath(next.path, entry.name)
          if (entry.directory) pending.push({ path, depth: next.depth + 1 })
          else held.push(path.slice(movedRoot.length + 1))
        }
      }
      return held.sort(compareCodePoints)
    },
    reindex,
  }
}
