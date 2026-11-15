import { useCallback, useMemo, useState } from 'react'
import { READ_MODEL_MAIN_LIST_LIMIT } from './readModelListRows'

export type MergedListPaging = {
  /** Rows a list asks for: one more 250-row page per "load more" (reset when its query changes). */
  limitFor: (listId: string, queryKey: string) => number
  loadMore: (listId: string, queryKey: string) => void
}

/**
 * "Load more" state of the main lists, M2 step 7: how many 250-row pages each list
 * has asked for. The list re-runs its one read-model query (a session read while
 * several vaults are mounted, one SQL query over the vault set) with that many rows
 * as its limit; there is no per-vault cursor. A changed search, filter or vault
 * filter is a new list and starts from its first page again.
 */
export function useMergedListPaging(): MergedListPaging {
  const [pages, setPages] = useState<Record<string, { queryKey: string; pages: number }>>({})
  const limitFor = useCallback((listId: string, queryKey: string) => {
    const entry = pages[listId]
    return (entry?.queryKey === queryKey ? entry.pages : 1) * READ_MODEL_MAIN_LIST_LIMIT
  }, [pages])
  const loadMore = useCallback((listId: string, queryKey: string) => {
    setPages((current) => {
      const entry = current[listId]
      return { ...current, [listId]: { queryKey, pages: (entry?.queryKey === queryKey ? entry.pages : 1) + 1 } }
    })
  }, [])
  return useMemo(() => ({ limitFor, loadMore }), [limitFor, loadMore])
}
