import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { vaultPathForObject } from '../domain/objectSchemas'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { loadVaultFiles } from './vault'

export interface ObjectRepository {
  /** Hydrate a full object from file (cached). Use for panel edit/detail views. */
  getObject(kind: ObjectKind, id: string): Promise<WorkspaceObject | null>
  /** Hydrate full objects from their files in one read (cached hits are not read again). */
  getObjects(requests: readonly { kind: ObjectKind; id: string }[]): Promise<Array<WorkspaceObject | null>>
  /** Hydrate a full object from file with cache/error metadata. */
  getObjectResult(kind: ObjectKind, id: string): Promise<ObjectHydrationResult>
  /** Replace the cached hydrated object with the app's latest canonical object. */
  cacheObject(kind: ObjectKind, object: WorkspaceObject): void
  /** Synchronous cache lookup (no file read). */
  peekObject?(kind: ObjectKind, id: string): WorkspaceObject | undefined
  /** Invalidate the hydration cache for an object (e.g. after save). */
  invalidate(kind: ObjectKind, id: string): void
  /** Clear all cached hydrated objects. */
  clearCache(): void
  /** Listen for cache changes of any object (a newer copy cached from disk, an
   *  invalidation). Open panels use it to reload when their file changes. */
  subscribe?(listener: ObjectRepositoryListener): () => void
}

export type ObjectRepositoryListener = (kind: ObjectKind, id: string) => void

export type ObjectHydrationResult =
  | { status: 'loaded'; kind: ObjectKind; id: string; path: string; object: WorkspaceObject; fromCache: boolean }
  | { status: 'missing'; kind: ObjectKind; id: string; path: string; error: string }
  /** `cause: 'read'`: the file could not be read (absent or unreadable; `absent` when the platform's code says no file); `'parse'`: it exists but is invalid. */
  | { status: 'error'; kind: ObjectKind; id: string; path: string; error: string; cause?: 'read' | 'parse'; absent?: true }

/** Why an object whose file holds another id opens read-only, and how to fix it. */
function objectIdMismatchMessage(kind: ObjectKind, id: string, fileId: string) {
  const file = vaultPathForObject(kind, id)
  return `${file} holds the id ${fileId}, not ${id}, so it opens read-only (a save would write under the wrong id). Rename the file to ${fileId}${file.slice(file.lastIndexOf('.'))}, or set its id to ${id}, to edit it.`
}

export function objectRepositoryPath(vaultPath: string, kind: ObjectKind, id: string) {
  return joinVaultPath(vaultPath, vaultPathForObject(kind, id))
}

/**
 * Create an ObjectRepository backed by lazy file reads for full object hydration.
 */
export function createObjectRepository(
  vaultPath: string,
): ObjectRepository {
  const hydrationCache = new Map<string, WorkspaceObject>()
  const listeners = new Set<ObjectRepositoryListener>()

  function notify(kind: ObjectKind, id: string) {
    for (const listener of [...listeners]) listener(kind, id)
  }

  function cacheKey(kind: ObjectKind, id: string) {
    return `${kind}/${id}`
  }

  async function getObjectResult(kind: ObjectKind, id: string): Promise<ObjectHydrationResult> {
    const key = cacheKey(kind, id)
    const cached = hydrationCache.get(key)
    const absolutePath = objectRepositoryPath(vaultPath, kind, id)
    if (cached) {
      return { status: 'loaded', kind, id, path: absolutePath, object: cached, fromCache: true }
    }
    const result = await loadVaultFiles(vaultPath, [absolutePath])
    // An error for the file, or one keyed to the vault root (no vault API):
    // either way the object is unknown, never `missing` (READ-2: a caller
    // that creates on `missing` would overwrite a file it could not read).
    const loadError = result.errors.find((error) => error.path === absolutePath)
      ?? (result.objects.length === 0 ? result.errors[0] : undefined)
    if (loadError) {
      return { status: 'error', kind, id, path: absolutePath, error: loadError.message, cause: loadError.cause, ...(loadError.absent ? { absent: true as const } : {}) }
    }
    const object = result.objects.find((entry) => entry.id === id) ?? null
    if (object) hydrationCache.set(key, object)
    const other = object ? undefined : result.objects[0]
    if (other) {
      // FR10: the file holds another object's id. Never `missing` (that reads as "create it"): an
      // error that says why the panel is read-only and what to do.
      return { status: 'error', kind, id, path: absolutePath, error: objectIdMismatchMessage(kind, id, other.id), cause: 'parse' }
    }
    if (!object) {
      return { status: 'missing', kind, id, path: absolutePath, error: `${kind} ${id} was not found.` }
    }
    return { status: 'loaded', kind, id, path: absolutePath, object, fromCache: false }
  }

  return {
    async getObject(kind, id) {
      const result = await getObjectResult(kind, id)
      return result.status === 'loaded' ? result.object : null
    },
    async getObjects(requests) {
      const results: Array<WorkspaceObject | null> = requests.map(() => null)
      const misses: Array<{ index: number; kind: ObjectKind; id: string; path: string }> = []
      for (const [index, request] of requests.entries()) {
        const cached = hydrationCache.get(cacheKey(request.kind, request.id))
        if (cached) {
          results[index] = cached
          continue
        }
        misses.push({ index, kind: request.kind, id: request.id, path: objectRepositoryPath(vaultPath, request.kind, request.id) })
      }
      if (misses.length === 0) return results
      const loaded = await loadVaultFiles(vaultPath, misses.map((miss) => miss.path))
      const vaultDown = loaded.objects.length === 0 ? loaded.errors[0] : undefined
      for (const miss of misses) {
        const pathError = loaded.errors.find((error) => error.path === miss.path)
        if (pathError || (vaultDown && vaultDown.path !== miss.path)) continue
        const object = loaded.objects.find((entry) => entry.id === miss.id)
        if (!object) continue
        hydrationCache.set(cacheKey(miss.kind, miss.id), object)
        results[miss.index] = object
      }
      return results
    },
    getObjectResult,
    peekObject(kind, id) {
      return hydrationCache.get(cacheKey(kind, id))
    },
    cacheObject(kind, object) {
      const key = cacheKey(kind, object.id)
      if (hydrationCache.get(key) === object) return
      hydrationCache.set(key, object)
      notify(kind, object.id)
    },
    invalidate(kind, id) {
      hydrationCache.delete(cacheKey(kind, id))
      notify(kind, id)
    },
    clearCache() {
      const keys = [...hydrationCache.keys()]
      hydrationCache.clear()
      for (const key of keys) {
        const [kind, id] = key.split('/') as [ObjectKind, string]
        notify(kind, id)
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
