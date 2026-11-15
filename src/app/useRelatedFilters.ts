import { useCallback, useMemo, useState, type SetStateAction } from 'react'
import type {
  RelatedFiltersApi,
  RelatedFiltersRelatedKind,
  RelatedFiltersViewingKind,
} from './contexts/relatedFiltersTypes'

const EMPTY_FILTER_RECORD: Record<string, string> = Object.freeze({})

function relatedFiltersKey(viewingKind: RelatedFiltersViewingKind, relatedKind: RelatedFiltersRelatedKind): string {
  return `${viewingKind}:${relatedKind}`
}

/**
 * Centralized storage for per-panel "related list" filter state.
 *
 * Replaces 13 individual `useState<Record<string, string>>` slots that were
 * previously threaded through props (person/project/task/transcript/page x
 * related kind). Keyed internally by `${viewingKind}:${relatedKind}`; each
 * entry is a `Record<string, string>` mapping per-instance ids (e.g. task id,
 * page id, person name) to that panel's current filter string.
 *
 * Returns `{ get, set }` callbacks that are stable across re-renders. The
 * underlying map is held in a React state slot so updates trigger a re-render
 * of context consumers.
 */
export function useRelatedFilters(): RelatedFiltersApi {
  const [filtersMap, setFiltersMap] = useState<Map<string, Record<string, string>>>(() => new Map())

  const get = useCallback(
    (viewingKind: RelatedFiltersViewingKind, relatedKind: RelatedFiltersRelatedKind): Record<string, string> => {
      return filtersMap.get(relatedFiltersKey(viewingKind, relatedKind)) ?? EMPTY_FILTER_RECORD
    },
    [filtersMap],
  )

  const set = useCallback(
    (
      viewingKind: RelatedFiltersViewingKind,
      relatedKind: RelatedFiltersRelatedKind,
      updater: SetStateAction<Record<string, string>>,
    ): void => {
      setFiltersMap((current) => {
        const key = relatedFiltersKey(viewingKind, relatedKind)
        const prev = current.get(key) ?? EMPTY_FILTER_RECORD
        const next = typeof updater === 'function'
          ? updater(prev)
          : updater
        if (next === prev) return current
        const nextMap = new Map(current)
        nextMap.set(key, next)
        return nextMap
      })
    },
    [],
  )

  return useMemo<RelatedFiltersApi>(() => ({ get, set }), [get, set])
}
