import { awaitDeviceIndexWrites } from '../services/deviceIndexService'
import { vaultPathForObject } from '../domain/objectSchemas'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { ReadModelReader } from '../services/readModel/client/types'
import { readVaultFile } from '../services/vaultFileRead'
import { patchedObjectFromDisk, type VaultObjectPatch } from '../services/vaultObjectPatch'
import type { MountedVaultRuntime } from './mountedVaultRuntime'
import { createObjectMutationCoordinator, type ObjectMutationReport, type SaveManyRequest, type SaveObjectRequest } from './objectMutationCoordinator'
import { readModelAncestorIdsOf, readModelSubtreeHeightOf } from './objectHierarchyReadModel'
import { joinVaultPath, pathEscapesVault, slashPath } from '../domain/vaultPathIdentity'
import { errorMessage } from '../domain/errors.ts'
import { trimTrailingSlashes } from '../domain/trailingTrim'

/**
 * The read and save ports of one mounted vault, for the window's background services (the
 * scheduler, the tracker mirror: src/app/useVaultBackgroundServices.ts). They are captured
 * once, when the service starts for that vault, and never follow the window's "current"
 * vault: reads go through the read-model client bound to this vault's scope (READ-7), writes
 * through this vault's own write coordinator (STORE-9), and every write first checks that
 * the vault is still mounted with that coordinator — after the vault left the window (a
 * vault switch, an unmount) a write is refused ("no longer open in this window"), never routed to the
 * vault that is open now.
 */
export type VaultBackgroundPorts = {
  readonly vaultId: string
  readonly root: string
  /** The read model, scoped to this vault. */
  readonly reader: ReadModelReader
  /** Whether the vault is still mounted in the window with the coordinator these ports write through. */
  isMounted: () => boolean
  /** A new object (create-only unless `createOnly: false` is asked for a known file), or a whole-object save. */
  saveObject: (kind: ObjectKind, object: WorkspaceObject, options?: { createOnly?: boolean }) => Promise<void>
  /** Set only these fields on the object as its file holds it now (vaultObjectPatch.ts); a
   *  function patch is computed from that file. */
  patchObject: (kind: ObjectKind, id: string, patch: VaultObjectPatch) => Promise<void>
  /** The object as its file holds it now, or null when it is absent or unparseable; throws when unreadable. */
  readObject: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  /** Whether the object's file exists: null when that can't be told (READ-2). */
  objectFilePresence: (kind: ObjectKind, id: string) => Promise<boolean | null>
  /** Delete the object's file (a routine's runs past retention, K3): an automatic delete, never with undo. */
  deleteObject: (kind: ObjectKind, id: string) => Promise<void>
  indexCaughtUp?: () => Promise<boolean>
  /** A device-local file under this vault (a `.poutine/` runtime file), through this vault's write coordinator. */
  writeVaultText: (relativePath: string, content: string) => Promise<void>
  /** The object-mutation API (reports) over this vault's coordinator, for ports written against it (the mirror). */
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
}

export function createVaultBackgroundPorts(input: {
  runtime: Pick<MountedVaultRuntime, 'vaultId' | 'path' | 'writeCoordinator'>
  /** The window's read-model reader (any scope): the ports bind it to this vault. */
  reader: ReadModelReader
  isMounted: () => boolean
}): VaultBackgroundPorts {
  const { vaultId, path: root, writeCoordinator } = input.runtime
  const reader = input.reader.withScope(vaultId)
  const assertMounted = () => {
    if (!input.isMounted()) throw new Error(`The vault ${root} is no longer open in this window; the background write was not made.`)
  }
  const write = async (kind: ObjectKind, object: WorkspaceObject, createOnly: boolean) => {
    assertMounted()
    await writeCoordinator.saveObjectMutation(root, kind, object, 0, createOnly ? { createOnly: true } : undefined)
  }
  const deleteObject = async (kind: ObjectKind, id: string) => {
    assertMounted()
    await writeCoordinator.deleteObjectMutation(root, kind, id, 0)
  }
  // The report-shaped API (no window state: these writes update the vault's records through the
  // coordinator's own read-model step). A save without a previous version is a create: it
  // never writes over a file it did not read (READ-3), as the shell's saves do for objects
  // the vault is not known to hold.
  const mutations = createObjectMutationCoordinator({
    currentObjectById: () => undefined,
    upsertWorkspaceObject: () => undefined,
    removeWorkspaceObjectFromState: () => undefined,
    persistWorkspaceObject: (kind, object, _errorPath, options) => write(kind, object, Boolean(options?.createOnly)),
    ancestorIdsOf: readModelAncestorIdsOf(reader),
    subtreeHeightOf: readModelSubtreeHeightOf(reader),
  })
  const filePath = (kind: ObjectKind, id: string) => joinVaultPath(root, vaultPathForObject(kind, id))
  return {
    vaultId,
    root,
    reader,
    isMounted: input.isMounted,
    saveObject: (kind, object, options) => write(kind, object, options?.createOnly !== false),
    async patchObject(kind, id, patch) {
      assertMounted()
      const patched = await patchedObjectFromDisk(root, kind, id, patch)
      if (!patched) throw new Error(`${kind} ${id} no longer exists in the vault.`)
      await write(kind, patched.next, false)
    },
    async readObject(kind, id) {
      const read = await readVaultFile(filePath(kind, id))
      if (read.status === 'absent') return null
      if (read.status === 'unreadable') throw new Error(read.message)
      try {
        return parseWorkspaceObjectForKind(read.text, kind)
      } catch (error) {
        // A file that is there but unreadable is never "gone" (READ-2).
        throw new Error(`Unable to read ${filePath(kind, id)}: ${errorMessage(error)}`, { cause: error })
      }
    },
    async objectFilePresence(kind, id) {
      const read = await readVaultFile(filePath(kind, id))
      return read.status === 'unreadable' ? null : read.status === 'present'
    },
    deleteObject,
    indexCaughtUp: () => awaitDeviceIndexWrites(root),
    async writeVaultText(relativePath, content) {
      const relative = slashPath(relativePath).replace(/^\/+/u, '')
      if (!relative || pathEscapesVault(relative)) throw new Error('The vault file path leaves the vault.')
      assertMounted()
      const base = trimTrailingSlashes(root)
      await writeCoordinator.writeVaultFile(base, joinVaultPath(base, relative), content)
    },
    saveObjectMutation: (request) => mutations.save({ ...request, createOnly: request.createOnly || request.previous === undefined }),
    saveManyObjectMutations: (request) => mutations.saveMany({
      ...request,
      mutations: request.mutations.map((mutation) => (mutation.type === 'save' ? { ...mutation, createOnly: mutation.createOnly || mutation.previous === undefined } : mutation)),
    }),
  }
}
