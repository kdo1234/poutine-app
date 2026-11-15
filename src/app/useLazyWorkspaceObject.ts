import { useEffect, useRef, useState } from 'react'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { ObjectHydrationResult, ObjectRepository } from '../services/objectRepository'
import { errorMessageOr } from '../domain/errors.ts'

export type LazyWorkspaceObjectState<T extends WorkspaceObject> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; object: T; path: string; fromCache: boolean }
  | { status: 'missing'; path: string; error: string }
  | { status: 'error'; path: string; error: string }

type StoredLazyWorkspaceObjectState<T extends WorkspaceObject> = {
  requestKey: string
  state: LazyWorkspaceObjectState<T>
}

export function useLazyWorkspaceObject<T extends WorkspaceObject>(
  repository: ObjectRepository,
  kind: ObjectKind,
  id: string,
  options: { enabled?: boolean } = {},
): LazyWorkspaceObjectState<T> {
  const enabled = options.enabled ?? true
  const requestKey = enabled && id ? `${kind}:${id}` : ''
  const [storedState, setStoredState] = useState<StoredLazyWorkspaceObjectState<T>>({ requestKey: '', state: { status: 'idle' } })
  // Bumped when the repository caches a newer copy of this object (file watcher,
  // sync, Rebuild Index) so the open panel reloads instead of showing the
  // copy it hydrated when it opened. Dirty panels keep their drafts on top and
  // are flagged "changed on disk" by the dirty-base tracking.
  const [refreshGeneration, setRefreshGeneration] = useState(0)

  useEffect(() => {
    if (!enabled || !id || !repository.subscribe) return
    return repository.subscribe((changedKind, changedId) => {
      if (changedKind === kind && changedId === id) setRefreshGeneration((generation) => generation + 1)
    })
  }, [enabled, id, kind, repository])

  useEffect(() => {
    if (!enabled || !id) return
    let cancelled = false
    const pending = repository.getObjectResult(kind, id)
    void (async () => {
      let result: ObjectHydrationResult
      try {
        result = await pending
      } catch (error) {
        if (cancelled) return
        setStoredState({
          requestKey,
          state: {
            status: 'error',
            path: '',
            error: errorMessageOr(error, 'Unable to load object.'),
          },
        })
        return
      }
      if (cancelled) return
      if (result.status === 'loaded') {
        setStoredState((current) => current.requestKey === requestKey
          && current.state.status === 'loaded'
          && current.state.object === result.object
          ? current
          : {
            requestKey,
            state: {
              status: 'loaded',
              object: result.object as T,
              path: result.path,
              fromCache: result.fromCache,
            },
          })
        return
      }
      setStoredState({
        requestKey,
        state: {
          status: result.status,
          path: result.path,
          error: result.error,
        },
      })
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, id, kind, repository, requestKey, refreshGeneration])

  if (!requestKey) return { status: 'idle' }
  if (storedState.requestKey === requestKey) return storedState.state
  // A cached copy (e.g. a new object the app just saved and read back) is usable
  // right away: reporting "loading" would briefly disable — and blur — the editor.
  const cached = repository.peekObject?.(kind, id)
  if (cached) return { status: 'loaded', object: cached as T, path: '', fromCache: true }
  return { status: 'loading' }
}

/**
 * The object `id` as the panel last showed it read from its file, kept after the file is gone (a
 * delete or rename elsewhere), so the panel can show it as removed and restore it (FR6, FR7).
 * Call `observe` with the lazy state each render.
 */
export function useLastLoadedWorkspaceObject<T extends WorkspaceObject>(id: string) {
  const [last, setLast] = useState<{ id: string; object: T } | null>(null)
  const object = last?.id === id ? last.object : null
  const observe = (state: LazyWorkspaceObjectState<T>) => {
    // Derived from the lazy state while rendering (React's "adjust state on a prop change").
    if (state.status === 'loaded' && state.object !== object) setLast({ id, object: state.object })
  }
  return { object, observe }
}

export function usePublishLoadedWorkspaceObject<T extends WorkspaceObject>(
  state: LazyWorkspaceObjectState<T>,
  kind: ObjectKind,
  publish: (kind: ObjectKind, object: WorkspaceObject) => void,
) {
  const publishedKeyRef = useRef('')
  useEffect(() => {
    if (state.status !== 'loaded') return
    const updatedAt = 'updatedAt' in state.object ? String(state.object.updatedAt ?? '') : ''
    const key = `${state.object.id}:${updatedAt}`
    if (publishedKeyRef.current === key) return
    publishedKeyRef.current = key
    publish(kind, state.object)
  }, [kind, publish, state])
}

export function isLazyWorkspaceObjectMutationReady<T extends WorkspaceObject>(
  persisted: boolean,
  state: LazyWorkspaceObjectState<T>,
) {
  return !persisted || state.status === 'loaded'
}
