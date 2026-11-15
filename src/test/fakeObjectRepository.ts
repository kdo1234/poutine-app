import { vi } from 'vitest'
import { objectKindForId } from '../domain/objectKindConfig'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { objectRepositoryPath, type ObjectHydrationResult, type ObjectRepository } from '../services/objectRepository'

/**
 * The one in-memory ObjectRepository for tests (TEST-4). It answers the way
 * the real file-backed repository (src/services/objectRepository.ts) does, so
 * a test can't pass against an answer the app never gets:
 * - a stored object is `loaded` (from cache after the first read);
 * - an absent file is `status: 'error', cause: 'read'` (the real read throws
 *   for a missing file), never `missing`;
 * - an id listed in `unparseable` is `status: 'error', cause: 'parse'`;
 * - `platformApi: false` (no vault API) is `status: 'error'`: `loadVaultFiles`
 *   keys that error to the vault root, and the repository reports it for the
 *   object (never `missing`, which would let a caller create the object);
 * - `missing` is only for ids listed in `missingIds` (the real repository
 *   returns it when a file parses but holds no such object);
 * - objects are stored, cached and looked up by kind and id, as the real
 *   repository reads `<kind>/<id>` files: an object is filed under the kind its id
 *   names, or the kind given with it ({ kind, object }), and a request for another
 *   kind never returns it;
 * - `clearCache` notifies subscribers of every object it drops, as the real one does.
 */
export type FakeObjectRepositoryOptions = {
  root?: string
  platformApi?: boolean
  unparseable?: readonly string[]
  missingIds?: readonly string[]
}

export type FakeObjectRepository = ObjectRepository & {
  getObjectResult: ReturnType<typeof vi.fn<ObjectRepository['getObjectResult']>>
  /** Store (or replace) an object as if its file were written, under `kind` (default: the kind its id names). */
  put: (object: WorkspaceObject, kind?: ObjectKind) => void
}

/** An object to store, filed under the kind its id names unless a kind is given. */
export type FakeRepositoryEntry = WorkspaceObject | { kind: ObjectKind; object: WorkspaceObject }

function entryKind(object: WorkspaceObject, kind?: ObjectKind): ObjectKind {
  const resolved = kind ?? objectKindForId(object.id)
  if (!resolved) throw new Error(`fakeObjectRepository: ${object.id} names no object kind; pass { kind, object }.`)
  return resolved
}

export function fakeObjectRepository(objects: readonly FakeRepositoryEntry[] = [], options: FakeObjectRepositoryOptions = {}): FakeObjectRepository {
  const root = options.root ?? '/vault'
  const files = new Map<string, WorkspaceObject>()
  const cache = new Map<string, WorkspaceObject>()
  const unparseable = new Set(options.unparseable ?? [])
  const missing = new Set(options.missingIds ?? [])
  const listeners = new Set<(kind: ObjectKind, id: string) => void>()
  const key = (kind: ObjectKind, id: string) => `${kind}/${id}`
  for (const entry of objects) {
    // Every record has an id; a { kind, object } entry does not.
    const [object, kind] = 'id' in entry ? [entry, undefined] : [entry.object, entry.kind]
    files.set(key(entryKind(object, kind), object.id), object)
  }

  const getObjectResult = vi.fn(async (kind: ObjectKind, id: string): Promise<ObjectHydrationResult> => {
    const path = objectRepositoryPath(root, kind, id)
    const cached = cache.get(key(kind, id))
    if (cached) return { status: 'loaded', kind, id, path, object: cached, fromCache: true }
    if (options.platformApi === false) return { status: 'error', kind, id, path, error: 'Vault API is unavailable.' }
    if (unparseable.has(id)) return { status: 'error', kind, id, path, error: `Unable to parse ${path}.`, cause: 'parse' }
    if (missing.has(id)) return { status: 'missing', kind, id, path, error: `${kind} ${id} was not found.` }
    const object = files.get(key(kind, id))
    if (!object) return { status: 'error', kind, id, path, error: `ENOENT: no such file, open '${path}'`, cause: 'read', absent: true }
    cache.set(key(kind, id), object)
    return { status: 'loaded', kind, id, path, object, fromCache: false }
  })

  const notify = (kind: ObjectKind, id: string) => { for (const listener of [...listeners]) listener(kind, id) }

  return {
    getObjectResult,
    async getObject(kind, id) {
      const result = await getObjectResult(kind, id)
      return result.status === 'loaded' ? result.object : null
    },
    async getObjects(requests) {
      const results: Array<WorkspaceObject | null> = []
      for (const request of requests) {
        const result = await getObjectResult(request.kind, request.id)
        results.push(result.status === 'loaded' ? result.object : null)
      }
      return results
    },
    peekObject: (kind, id) => cache.get(key(kind, id)),
    cacheObject(kind, object) {
      cache.set(key(kind, object.id), object)
      notify(kind, object.id)
    },
    invalidate(kind, id) {
      cache.delete(key(kind, id))
      notify(kind, id)
    },
    clearCache() {
      const dropped = [...cache.keys()]
      cache.clear()
      for (const dropKey of dropped) {
        const [kind, id] = dropKey.split('/') as [ObjectKind, string]
        notify(kind, id)
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    put(object, kind) {
      const fileKey = key(entryKind(object, kind), object.id)
      files.set(fileKey, object)
      cache.delete(fileKey)
    },
  }
}
