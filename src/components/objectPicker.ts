import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ObjectReferenceSearch } from '../app/objectLinkSearch'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { objectPickerSizes, type ObjectPickerSize } from '../domain/objectPickerSizes'

/**
 * The one object picker owner (R9b; docs/ui-component-strategy.md "Object Picker"): the
 * debounced read-model search behind every object picker. The picker's highlighted row, keys and
 * stale-result guard (B7) are the combobox owner's (`useComboboxKeys` in ./comboboxKeys.ts, which
 * takes this search's answer as `search`). Rows render through `ReferenceResultList` /
 * `ResultList`; sizes come by name from src/domain/objectPickerSizes.ts.
 */

export const objectPickerWaitMs = 120

export type ObjectPickerSearch = {
  /** The rows of the last settled query (the previous rows stay while the next query is pending). */
  results: readonly ResolvedObjectReference[]
  /** The query `results` answer, or null when the picker is closed. */
  answeredQuery: string | null
  /** True when `results` answer the query typed now: settled, and not waiting for the read model. */
  current: boolean
  /** Settles `query` (default: the typed query) now, skipping the rest of the debounce. */
  settle: (query?: string) => void
}

/**
 * Rows for `query` from `search`, `size` rows at most, debounced so typing does not query the
 * read model on every keystroke. Opening the picker runs its first query at once; a null query
 * (picker closed) clears at once.
 */
export function useObjectPickerSearch(
  search: ObjectReferenceSearch | null | undefined,
  query: string | null,
  size: ObjectPickerSize,
  /** An object id the picker never offers (through the read-model query), e.g. the note being edited. */
  excludeId?: string,
): ObjectPickerSearch {
  const limit = objectPickerSizes[size]
  const open = query !== null
  const [settled, setSettled] = useState<{ open: boolean; query: string | null }>({ open, query })
  // Opening (or closing) the picker resets the settled query right away, so the first rows of a
  // fresh search are not delayed or stale.
  if (settled.open !== open) setSettled({ open, query })
  useEffect(() => {
    if (query === null) return
    const timer = window.setTimeout(() => setSettled({ open: true, query }), objectPickerWaitMs)
    return () => window.clearTimeout(timer)
  }, [query])
  const answeredQuery = open && settled.open ? settled.query : query
  const fresh = useMemo(() => {
    if (!search || answeredQuery === null) return []
    return search(answeredQuery, limit, excludeId)
  }, [limit, search, answeredQuery, excludeId])
  const loading = Boolean(search?.loading?.())
  // While the read model has not answered the settled query, the last answered rows stay
  // visible (no empty flash), and `current` says they are not this query's.
  const [shown, setShown] = useState(fresh)
  if (!loading && shown !== fresh) setShown(fresh)
  const results = loading ? shown : fresh
  const current = answeredQuery === query && !loading
  const settle = useCallback((next: string | null = query) => {
    if (next !== null) setSettled({ open: true, query: next })
  }, [query])
  return { results, answeredQuery, current, settle }
}
