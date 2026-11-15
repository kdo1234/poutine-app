import type { ResolvedObjectReference } from '../domain/objectReferences'
import { stripBidiControls } from '../domain/visibleText'
import { objectDisplayTitleFromIndex } from '../domain/objectTitles'
import type { ReadModelListKind } from '../services/readModel/types'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelView } from '../services/readModel/client/types'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { rankSearchMatches } from '../services/readModel/searchQuery'
import { boundedCache } from '../domain/boundedCache'

/**
 * Read-model search behind the editor's `[[` object-link popover and the
 * toolbar "Insert object link" search: one bounded FTS query over every kind
 * (active objects only), re-ranked so title matches beat body matches.
 * `kinds` narrows it to the kinds a reference field accepts (pickers).
 * No in-memory vault scans, no per-kind windows.
 */

export type ObjectReferenceSearch = ((query: string, limit: number, excludeId?: string) => readonly ResolvedObjectReference[]) & {
  /** True when the read model could not answer (none, or its last query failed):
   *  an empty result is then unknown, and pickers show the shared unavailable
   *  message instead of "No matches" (READ-5). */
  unavailable?: () => boolean
  /** True when the last search's answer has not arrived yet (its owner re-renders when it
   *  does): an empty result is then pending, never "No matches". */
  loading?: () => boolean
}

const objectReferenceSearchLoadingLabel = 'Searching…'

/** Searching… while an answer is pending, the shared unavailable message when the read model
 *  can't answer (READ-5), otherwise `noMatchesLabel`: what an empty result list says. */
export function objectReferenceSearchEmptyLabel(search: ObjectReferenceSearch | null | undefined, noMatchesLabel: string): string {
  if (search?.unavailable?.()) return readModelUnavailableMessage
  if (search?.loading?.()) return objectReferenceSearchLoadingLabel
  return noMatchesLabel
}

/** The read-model view the search reads through (READ-7); its answers arrive asynchronously. */
export type ObjectLinkSearchIndex = ReadModelView | null | undefined

// Candidates fetched before ranking: large enough that an exact title match is
// not crowded out by more recently edited body matches.
const candidateLimit = 100
const cacheLimit = 64

type RankableRow = Pick<WorkspaceIndexSearchRow, 'title'>

/** Stable re-rank through the one search-ranking owner (X4): exact title, title prefix, title word prefix, title text, then body/field matches; the index's order within a tier. */
export function rankObjectLinkRows<Row extends RankableRow>(rows: readonly Row[], query: string): Row[] {
  return rankSearchMatches(rows, query, (row) => ({ title: row.title }))
}

/** A search row's display title: one line of the read model's title (a note's is its whole body), from the one title owner. */
export function objectLinkRowTitle(row: Pick<WorkspaceIndexSearchRow, 'kind' | 'title' | 'id'>): string {
  return objectDisplayTitleFromIndex(row)
}

function referenceFromRow(row: WorkspaceIndexSearchRow): ResolvedObjectReference {
  return {
    kind: row.kind,
    id: row.id,
    title: stripBidiControls(row.title).trim() || row.id,
    exists: true,
    path: row.path || undefined,
  }
}

/**
 * A memoized search function bound to one read-model view. A view changes identity
 * whenever an answer it served changed, so a new view gets a new search function and a
 * fresh cache. A search whose answer has not arrived yet answers [] (not cached, not
 * unavailable); the view's owner re-renders when it lands.
 */
export function createObjectLinkSearch(index: ObjectLinkSearchIndex, options: { kinds?: readonly ReadModelListKind[] } = {}): ObjectReferenceSearch {
  const kinds = options.kinds?.length ? [...options.kinds] : undefined
  const cache = boundedCache<string, readonly ResolvedObjectReference[]>(cacheLimit)
  let failed = false
  let pending = false
  const search: ObjectReferenceSearch = (query, limit, excludeId) => {
    const key = `${limit}\u0000${excludeId ?? ''}\u0000${query.trim().toLowerCase()}`
    const cached = cache.get(key)
    pending = false
    if (cached) return cached
    let results: readonly ResolvedObjectReference[] = []
    if (index) {
      const args = query.trim()
        ? { query, options: { archive: 'active' as const, limit: candidateLimit, ...(excludeId ? { excludeId } : {}), ...(kinds ? { kinds } : {}) } }
        : { query: '', options: { archive: 'active' as const, sort: 'updated' as const, direction: 'desc' as const, limit, ...(excludeId ? { excludeId } : {}), ...(kinds ? { kinds } : {}) } }
      const answer = index.state('globalSearchRows', args)
      // The previous question's rows standing in (useReadModelView) are not this query's answer:
      // ranked and cached as if they were, a fast Enter in a picker picked one of them (B7).
      if (answer.status === 'loading' || answer.isPlaceholder) {
        pending = true
        return []
      }
      if (answer.status === 'error' || !answer.data) {
        failed = true
        return []
      }
      results = rankObjectLinkRows(answer.data.map((row) => ({ ...row, title: objectLinkRowTitle(row) })), query).slice(0, limit).map(referenceFromRow)
      failed = false
    }
    cache.set(key, results)
    return results
  }
  search.unavailable = () => failed || !index
  search.loading = () => pending
  return search
}
