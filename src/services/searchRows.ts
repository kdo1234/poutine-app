// Leaf types only. The read-model barrel and sqliteIndex import this module, so a type import from either closes a cycle.
import type { ReadModelGlobalSearchRow, WorkspaceIndexSearchRow } from './readModel/types'

export type SearchRowKind = WorkspaceIndexSearchRow['kind'] | ReadModelGlobalSearchRow['kind']

export function workspaceSearchRow<K extends SearchRowKind>(
  kind: K,
  id: string,
  title: string,
  createdAt: string | undefined,
  updatedAt: string,
  path: string,
  meta: string,
): (K extends ReadModelGlobalSearchRow['kind'] ? ReadModelGlobalSearchRow : WorkspaceIndexSearchRow) & { kind: K } {
  return {
    kind,
    id,
    title,
    createdAt,
    updatedAt,
    path,
    meta,
  }
}

export function searchResultPayload<T>(
  totalCount: number,
  matchedCount: number,
  fallbackUsed: boolean,
  items: T[],
) {
  return {
    totalCount,
    matchedCount,
    fallbackUsed,
    items,
  }
}
