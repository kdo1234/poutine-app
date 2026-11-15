import { naturalSearchSpecFor, parseNaturalLanguageObjectSearch } from './naturalLanguageObjectSearch'
import type { NaturalLanguageObjectSearchQuery, NaturalLanguagePersonResolver, ReadModelGlobalSearchInput, SupportedReadModelGlobalSearchKind } from './naturalSearchRowHelpers'
import { resolvePersonReference, type PersonResolutionVia } from '../domain/personResolver'
import { makePersonDirectory } from './personDirectory'
import { readModelSnapshotAvailability } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { readModelListQueryKinds, type ReadModelListKind } from '../services/readModel'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelView } from '../services/readModel/client/types'
import { compareCodePoints } from '../domain/compareCodePoints'

export const READ_MODEL_GLOBAL_SEARCH_LIMIT = 250

export type ReadModelGlobalSearchResult = {
  rows: WorkspaceIndexSearchRow[]
  handledKinds: SupportedReadModelGlobalSearchKind[]
  recognizedNaturalSearch: boolean
  /** Set until the read answers (READ-5). An empty `rows` is then not "no matches". */
  loading?: boolean
  /** Set when the read model can't answer (READ-5). An empty `rows` is then not "no matches". */
  error?: string
}

export function readModelGlobalSearchKindsFromFilters(kinds: unknown): SupportedReadModelGlobalSearchKind[] {
  const requestedKinds = Array.isArray(kinds) && kinds.length ? kinds : readModelListQueryKinds
  const readModelKindSet = new Set<ReadModelListKind>(readModelListQueryKinds)
  return requestedKinds.filter((kind): kind is SupportedReadModelGlobalSearchKind => readModelKindSet.has(kind as ReadModelListKind))
}

/** The steps a natural-language person phrase may resolve through: an exact person (id,
 *  email, full name or unique first name). Prefix and fuzzy matches would eat ordinary
 *  search words ("tasks for review"), so the phrase then stays search text. */
const naturalLanguagePersonSteps: ReadonlySet<PersonResolutionVia> = new Set(['me', 'id', 'redirect', 'email', 'name', 'first-name'])

/**
 * Resolves the person of a natural-language phrase ("tasks assigned to Riley") through the
 * one person resolver over the read model's bounded name lookups (`personNameMatches`,
 * READ-1), never a person list. '' when nobody or several people match, or the read model
 * can't answer (fails closed: the phrase then stays plain search text).
 */
export function naturalLanguagePersonResolver(readModel: ReadModelView | null | undefined, currentUserId = ''): NaturalLanguagePersonResolver {
  if (!readModel) return () => ''
  const directory = makePersonDirectory({ personRecords: [], readModel })
  return (text) => {
    const resolution = resolvePersonReference(text, { directory, currentUserId })
    return resolution.status === 'resolved' && naturalLanguagePersonSteps.has(resolution.via) ? resolution.id : ''
  }
}

/** A mounted vault (its one-vault read-model scope) and its own current user (its settings'; the primary's is the session's). */
export type VaultSearchIndex = { vaultId: string; currentUserId?: string }

/**
 * Global search over several mounted vaults (multi-vault M2) with
 * natural-language people ("tasks assigned to Riley") resolved in each vault's
 * own person index: a person has a different id in every vault (email-born ids
 * are salted with the vault id), so the phrase is parsed and run per vault and
 * each row is answered by its own vault. The current user ("my tasks") is each
 * vault's own (its settings'; the primary's is the session's). When no vault recognizes the phrase this is
 * the plain session search on `sessionIndex` (one cursor walk over every
 * vault). Rows carry their `vaultId`; natural results are merged by
 * `updatedAt` in the requested direction and cut to `limit`. `sessionIndex` is the
 * session-scoped view; each vault reads through it with its own one-vault scope.
 */
/** A name phrase the natural-language parser resolves through `personNameMatches` (not me, an id, or an email). */
function personNameLookupQuery(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed || trimmed.includes('@') || /^person_[a-z0-9_]+$/u.test(trimmed)) return null
  const normalized = trimmed.toLowerCase()
  if (normalized === 'me' || normalized === 'i') return null
  return trimmed
}

export function queryMergedReadModelGlobalSearchRows(
  sessionIndex: ReadModelView | null | undefined,
  vaults: readonly VaultSearchIndex[],
  input: Omit<ReadModelGlobalSearchInput, 'readModel'>,
): ReadModelGlobalSearchResult {
  // A vault whose person lookup has not answered yet must not drop out of the merge:
  // "tasks for Riley" would otherwise show the vaults that already resolved.
  let personLookupLoading = false
  const perVault = vaults.map((vault, position) => {
    const vaultView = sessionIndex?.withScope(vault.vaultId)
    // Every vault's own current user answers "my tasks" there (READ-1); the primary's is the session's.
    const currentUserId = position === 0 ? input.currentUserId : vault.currentUserId ?? ''
    const resolve = naturalLanguagePersonResolver(vaultView, currentUserId)
    const parsed = parseNaturalLanguageObjectSearch(input.query, (text) => {
      const query = personNameLookupQuery(text)
      if (query && vaultView && readModelSnapshotAvailability(vaultView.state('personNameMatches', { query })) === 'loading') personLookupLoading = true
      return resolve(text)
    }, currentUserId)
    return { vault, vaultView, currentUserId, parsed }
  })
  const natural = perVault.some(({ parsed }) => naturalSearchKind(parsed, input.kinds) !== undefined)
  if (personLookupLoading && natural) {
    return { rows: [], handledKinds: [...new Set(perVault.flatMap(({ parsed }) => {
      const kind = naturalSearchKind(parsed, input.kinds)
      return kind ? [kind] : []
    }))], recognizedNaturalSearch: true, loading: true }
  }
  if (!natural) return queryReadModelGlobalSearchRows({ ...input, readModel: sessionIndex })
  const limit = input.limit ?? READ_MODEL_GLOBAL_SEARCH_LIMIT
  // A named person that only some vaults know narrows the search to those vaults
  // (elsewhere the unresolved name would drop out and match every task).
  const anyAssignee = perVault.some(({ parsed }) => Boolean(parsed.assigneeId))
  const results = perVault.filter(({ parsed }) => !anyAssignee || Boolean(parsed.assigneeId)).map(({ vault, vaultView, currentUserId }) => {
    const result = queryReadModelGlobalSearchRows({ ...input, readModel: vaultView, currentUserId, limit, offset: 0 })
    return { ...result, rows: result.rows.map((row) => ({ ...row, vaultId: vault.vaultId })) }
  })
  const ascending = input.direction === 'asc'
  // A vault that has not answered contributes no rows: its miss is not an empty vault (READ-5).
  const rows = results.filter((result) => !result.loading && !result.error).flatMap((result) => result.rows)
    .map((row, position) => ({ row, position }))
    .sort((left, right) => (ascending ? 1 : -1) * compareCodePoints(left.row.updatedAt, right.row.updatedAt) || left.position - right.position)
    .map(({ row }) => row)
    .slice(0, limit)
  return {
    rows,
    handledKinds: [...new Set(results.flatMap((result) => result.handledKinds))],
    recognizedNaturalSearch: true,
    ...mergedSearchFlags(results),
  }
}

/** A merged search is ready when every vault answered, or when one of them did and has rows. Otherwise a vault still loading stays loading, and a failure is unavailable (READ-5). */
function mergedSearchFlags(results: readonly ReadModelGlobalSearchResult[]): { loading?: boolean; error?: string } {
  const hasRows = results.some((result) => !result.loading && !result.error && result.rows.length > 0)
  if (hasRows || results.every((result) => !result.loading && !result.error)) return {}
  if (results.some((result) => result.loading)) return { loading: true }
  return { error: readModelUnavailableMessage }
}

/** The parsed phrase's kind when it is recognized, searched and has a natural list query. */
function naturalSearchKind(parsed: NaturalLanguageObjectSearchQuery, kinds: readonly SupportedReadModelGlobalSearchKind[]): SupportedReadModelGlobalSearchKind | undefined {
  const kind = kinds.find((candidate) => candidate === parsed.kind)
  return parsed.recognized && kind && naturalSearchSpecFor(kind)?.rows ? kind : undefined
}

export function queryReadModelGlobalSearchRows(input: ReadModelGlobalSearchInput): ReadModelGlobalSearchResult {
  const limit = input.limit ?? READ_MODEL_GLOBAL_SEARCH_LIMIT
  const offset = input.offset ?? 0
  const parsed = parseNaturalLanguageObjectSearch(input.query, naturalLanguagePersonResolver(input.readModel, input.currentUserId ?? ''), input.currentUserId)
  const naturalKind = naturalSearchKind(parsed, input.kinds)
  if (naturalKind) {
    const answer = naturalSearchSpecFor(naturalKind)?.rows?.(parsed, input, { limit, offset }) ?? { rows: [] }
    return {
      handledKinds: [naturalKind],
      recognizedNaturalSearch: true,
      rows: answer.rows,
      ...(answer.loading ? { loading: true } : {}),
      ...(answer.error ? { error: answer.error } : {}),
    }
  }

  // No kinds selected is a successful empty search. It does not ask the index.
  if (input.kinds.length === 0) {
    return { rows: [], handledKinds: [], recognizedNaturalSearch: false }
  }

  const snapshot = input.readModel?.state('globalSearchRows', {
    query: input.query,
    options: {
      kinds: [...input.kinds],
      ...(input.sort ? { sort: input.sort } : {}),
      ...(input.direction ? { direction: input.direction } : {}),
      archive: input.archive,
      limit,
      offset,
    },
  })
  const availability = readModelSnapshotAvailability(snapshot)
  if (availability === 'loading') {
    return { rows: [], handledKinds: input.kinds.slice(), recognizedNaturalSearch: false, loading: true }
  }
  if (availability !== 'ready' || !snapshot?.data) {
    return { rows: [], handledKinds: input.kinds.slice(), recognizedNaturalSearch: false, error: readModelUnavailableMessage }
  }
  return {
    handledKinds: input.kinds.slice(),
    recognizedNaturalSearch: false,
    rows: snapshot.data,
  }
}

