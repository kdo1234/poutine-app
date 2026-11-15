/**
 * The read-model operation registry: every read the app does against the device index,
 * defined once (READ-7, docs/technical-guide.md "Read-Model Client").
 *
 * An operation is `(db: ReadModelDb, args) => result`: the connection and vault scope the
 * index owner resolved, plus plain arguments. Windows never call these directly — they
 * send `{ op, args, scope }` through their `ReadModelClient` (`client.ts`), and the
 * transport runs the operation where the database lives: the device index owner (the
 * desktop's index service over a MessagePort, the iOS owner over the `poutine-index:`
 * scheme). So args and results are structured-cloneable data only — no functions, class
 * instances, Proxies or identity-keyed side tables (the tests' in-process transport clones
 * both to catch a violation early).
 *
 * Query logic lives in the read-model modules this file dispatches to; nothing here
 * re-implements SQL.
 */
import { queryAggregateRollup, queryCalendarRows, type CalendarRowsArgs, type CalendarRowsResult, queryGlobalSearchRowsByIdsFromDb, queryGlobalSearchRowsFromDb, queryListFilterOptions, queryListRows, querySessionListRows } from '../queries'
import { queryNoteBacklinks, queryObjectLinksFrom, queryObjectLinksTo, type NoteBacklinkRow, type ObjectLinkRow } from '../objectLinks'
import { queryPeopleMentionedIn, queryPeopleWithEmails, queryPersonCandidatesByIds, queryPersonContextPage, queryPersonFullNameHolders, queryPersonIdsForEmail, queryPersonNameMatches, queryPersonMergedReferrerCount, queryPersonRedirects, queryPersonRoster, queryPersonTrackerAccounts, queryStaleMergedPersonIds, type PersonCandidateRow, type StaleMergedPersonId, type PersonEmailRow, type PersonNameMatches, type PersonTrackerAccountRow } from '../personIndex'
import { queryDeleteBlockingRefs, queryObjectReferrers, type DeleteBlockingRef, type ObjectReferrer } from '../objectRefs'
import { queryFileLinkers, type FileLinker } from '../fileLinks'
import { queryPersonTextResolution, type PersonTextResolution } from '../personResolution'
import { queryObjectAncestorIds, queryObjectDescendantIds, queryObjectSubtreeHeight } from '../objectHierarchy'
import { queryExistingObjectIds, queryMaxColumnValue, queryObjectColumnValues, queryObjectIdsWithColumnContaining, queryObjectIdsWithColumnValue, queryObjectIdsWithTitle, queryObjectTitleCandidates, queryObjectTitleMatches, type ObjectTitleCandidate, type ObjectTitleLookupOptions } from '../objectLookups'
import { queryRecurringChainHeads, queryRecurringChainMembers, queryRecurringOccurrenceTaken, type RecurringChainHead } from '../recurringChains'
import { queryTeamIdsForPerson, queryTeamMemberIds, queryTeamSubteamEdges, type TeamSubteamEdge } from '../teamIndex'
import { objectEmbeddingStats, pendingEmbeddingTargets, type EmbeddingTarget, type ObjectEmbeddingStats } from '../embeddings'
import { semanticSearchRowsFromDb, type SemanticSearchOptions, type SemanticSearchRow } from '../semanticSearch'
import { indexMetadataCountRowsWhereEquals, indexMetadataTableCounts, indexMetadataTableNames } from '../indexMetadata'
import { indexedVaultCommitFromDb } from '../indexState'
import { readablePersistedObjectIdsFromDb, readModelIdsForKindFromDb } from '../persistedObjectIds'
import { configuredReadModelStatusSnapshotFromDb, type ReadModelStatusSnapshotCore } from '../statusSnapshot'
import { readOnlySqlConsoleQuery, type SqlConsoleResult } from '../sqlConsole'
import { isSessionScope, type ReadModelDb } from '../vaultScope'
import { validateScopeObjectFiles, type ObjectFileValidation, type ObjectValidationFiles } from '../objectFileValidation'
import type { ObjectKind } from '../../../domain/types'
import type { ListFilterOptionsResult, ListQueryInput, ListQueryResult, ReadModelAggregateOp, ReadModelAggregateResult, ReadModelGlobalSearchOptions, ReadModelGlobalSearchRow, ReadModelListFilterOptions, ReadModelListKind, ReadModelListRow } from '../types'
import { queryTagSuggestions, type TagSuggestion } from '../tagQueries'

/** What the index owner knows about a vault's index beyond its rows (not SQL state). */
export type ReadModelOwnerContext = {
  /** The index is new or rebuilt and not yet persisted. */
  schemaStale: boolean
  /** The owner's vault files, where the owner can read them (its reader threads): object-file validation reads them. */
  files?: ObjectValidationFiles
}

/** One registered read. `run` executes where the database lives (the index owner). */
export type ReadModelOp<Args, Result> = {
  run: (db: ReadModelDb, args: Args, owner: ReadModelOwnerContext) => Result
}

function op<Args, Result>(run: (db: ReadModelDb, args: Args, owner: ReadModelOwnerContext) => Result): ReadModelOp<Args, Result> {
  return { run }
}

type AnyListInput = ListQueryInput<ReadModelListKind>

export const readModelOps = {
  // Lists, filter options, rollups and global search (queries.ts).
  // A session read (several vaults in one database) pages through the bound like the in-window merge did.
  listRows: op((db, args: { input: AnyListInput }): ListQueryResult<ReadModelListRow<ReadModelListKind>> => (isSessionScope(db.scope) ? querySessionListRows(db, args.input) : queryListRows(db, args.input))),
  listFilterOptions: op((db, args: { kind: ReadModelListKind }): ListFilterOptionsResult<ReadModelListFilterOptions<ReadModelListKind>> => queryListFilterOptions(db, args)),
  aggregateRollup: op((db, args: { input: AnyListInput; op: ReadModelAggregateOp; groupLimit?: number }): ReadModelAggregateResult => queryAggregateRollup(db, args.input, args.op, args.groupLimit)),
  globalSearchRows: op((db, args: { query: string; options?: ReadModelGlobalSearchOptions }): ReadModelGlobalSearchRow[] => queryGlobalSearchRowsFromDb(db, args.query, args.options ?? {})),
  globalSearchRowsByIds: op((db, args: { kind: ReadModelListKind; ids: readonly string[] }): ReadModelGlobalSearchRow[] => queryGlobalSearchRowsByIdsFromDb(db, args.kind, args.ids)),
  // Reverse links (object_refs via objectLinks.ts) and referrer rows (objectRefs.ts).
  objectLinksTo: op((db, args: { toId: string }): ObjectLinkRow[] => queryObjectLinksTo(db, args.toId)),
  objectLinksFrom: op((db, args: { fromId: string }): ObjectLinkRow[] => queryObjectLinksFrom(db, args.fromId)),
  noteBacklinks: op((db, args: { toId: string }): NoteBacklinkRow[] => queryNoteBacklinks(db, args.toId)),
  objectReferrers: op((db, args: { ids: readonly string[] }): ObjectReferrer[] => queryObjectReferrers(db, args.ids)),
  deleteBlockingRefs: op((db, args: { ids: readonly string[] }): DeleteBlockingRef[] => queryDeleteBlockingRefs(db, args.ids)),
  recurringChainMembers: op((db, args: { rootId: string }): string[] => queryRecurringChainMembers(db, args.rootId)),
  // The people index (personIndex.ts).
  personIdsForEmail: op((db, args: { email: string }): string[] => queryPersonIdsForEmail(db, args.email)),
  personTrackerAccounts: op((db, args: { prefix: string }): PersonTrackerAccountRow[] => queryPersonTrackerAccounts(db, args.prefix)),
  peopleWithEmails: op((db, args: { emails: readonly string[] }): PersonEmailRow[] => queryPeopleWithEmails(db, args.emails)),
  personRedirects: op((db, args: { ids: readonly string[] }): Record<string, string> => queryPersonRedirects(db, args.ids)),
  // References that still name a merged-away person (the convergent rewrite pass, the survivor's delete block).
  staleMergedPersonIds: op((db, args: { limit: number }): StaleMergedPersonId[] => queryStaleMergedPersonIds(db, args.limit)),
  personMergedReferrerCount: op((db, args: { personId: string }): number => queryPersonMergedReferrerCount(db, args.personId)),
  // Name matching for the person resolver and its users (bounded: folded name keys, trigram FTS).
  personNameMatches: op((db, args: { query: string }): PersonNameMatches => queryPersonNameMatches(db, args.query)),
  personCandidatesByIds: op((db, args: { ids: readonly string[] }): PersonCandidateRow[] => queryPersonCandidatesByIds(db, args.ids)),
  personFullNameHolders: op((db, args: { names: readonly string[] }): Record<string, string[]> => queryPersonFullNameHolders(db, args.names)),
  peopleMentionedIn: op((db, args: { text: string; limit: number }): PersonCandidateRow[] => queryPeopleMentionedIn(db, args.text, args.limit)),
  personContextPage: op((db, args: { limit: number }): PersonCandidateRow[] => queryPersonContextPage(db, args.limit)),
  /** Every person: static person-array picker options and the eval prompts' roster only (READ-1 allowlist). */
  personRoster: op((db, _args: Record<string, never>): PersonCandidateRow[] => queryPersonRoster(db)),
  /** Text → one person, run in the owner for a native chooser with no web view (the iPad paper editor; personResolution.ts). */
  personTextResolution: op((db, args: { text: string; currentUserId: string }): PersonTextResolution => queryPersonTextResolution(db, args.text, args.currentUserId)),
  // Single-purpose lookups (objectLookups.ts).
  objectIdsWithTitle: op((db, args: { kind: ReadModelListKind; title: string; options?: ObjectTitleLookupOptions }): string[] => queryObjectIdsWithTitle(db, args.kind, args.title, args.options)),
  objectTitleCandidates: op((db, args: { kind: ReadModelListKind; limit?: number }): ObjectTitleCandidate[] => queryObjectTitleCandidates(db, args.kind, args.limit === undefined ? {} : { limit: args.limit })),
  /** Objects whose title may fuzzy-match `query`, whatever their age (dictation; a trigram FTS lookup). */
  objectTitleMatches: op((db, args: { kind: ReadModelListKind; query: string }): ObjectTitleCandidate[] => queryObjectTitleMatches(db, args.kind, args.query)),
  existingObjectIds: op((db, args: { kind: ReadModelListKind; ids: readonly string[] }): string[] => queryExistingObjectIds(db, args.kind, args.ids)),
  objectIdsWithColumnContaining: op((db, args: { kind: ReadModelListKind; column: string; text: string; excludeIds?: readonly string[]; limit?: number }): string[] => queryObjectIdsWithColumnContaining(db, args.kind, args.column, args.text, { ...(args.excludeIds ? { excludeIds: args.excludeIds } : {}), ...(args.limit === undefined ? {} : { limit: args.limit }) })),
  // Who links a vault file (fileLinks.ts): re-clip cleanup and note-image cleanup ask before they delete.
  fileLinkers: op((db, args: { paths: readonly string[] }): FileLinker[] => queryFileLinkers(db, args.paths)),
  objectColumnValues: op((db, args: { kind: ReadModelListKind; ids: readonly string[]; columns: readonly string[] }): Record<string, Record<string, string>> => queryObjectColumnValues(db, args.kind, args.ids, args.columns)),
  objectIdsWithColumnValue: op((db, args: { kind: ReadModelListKind; column: string; values: readonly string[]; limit?: number }): string[] => queryObjectIdsWithColumnValue(db, args.kind, args.column, args.values, args.limit === undefined ? {} : { limit: args.limit })),
  maxColumnValue: op((db, args: { kind: ReadModelListKind; column: string; where: Readonly<Record<string, string>>; excludeIds?: readonly string[] }): number | null => queryMaxColumnValue(db, args.kind, args.column, args.where, args.excludeIds ? { excludeIds: args.excludeIds } : {})),
  // Same-kind parent hierarchies (objectHierarchy.ts) and teams (teamIndex.ts).
  objectAncestorIds: op((db, args: { kind: ReadModelListKind; id: string }): string[] => queryObjectAncestorIds(db, args.kind, args.id)),
  objectDescendantIds: op((db, args: { kind: ReadModelListKind; id: string }): string[] => queryObjectDescendantIds(db, args.kind, args.id)),
  objectSubtreeHeight: op((db, args: { kind: ReadModelListKind; id: string }): number => queryObjectSubtreeHeight(db, args.kind, args.id)),
  // The calendar's rows of one date range, per calendar kind (queries.ts).
  calendarRows: op((db, args: CalendarRowsArgs): CalendarRowsResult => queryCalendarRows(db, args)),
  // Recurring-task chains for the scheduler's successor step (recurringChains.ts).
  recurringChainHeads: op((db, args: { today: string; afterId?: string; limit?: number }): RecurringChainHead[] => queryRecurringChainHeads(db, args)),
  recurringOccurrenceTaken: op((db, args: { rootId: string; date: string }): boolean => queryRecurringOccurrenceTaken(db, args)),
  teamMemberIds: op((db, args: { teamId: string }): string[] => queryTeamMemberIds(db, args.teamId)),
  teamIdsForPerson: op((db, args: { personId: string }): string[] => queryTeamIdsForPerson(db, args.personId)),
  teamSubteamEdges: op((db, _args: Record<string, never>): TeamSubteamEdge[] => queryTeamSubteamEdges(db)),
  // Tags in use on tasks and notes, by prefix (tagQueries.ts): the quick-add `#` popup.
  tagSuggestions: op((db, args: { prefix: string; limit: number }): TagSuggestion[] => queryTagSuggestions(db, args)),
  // Local semantic search (embeddings.ts, semanticSearch.ts). Vectors travel as number[].
  pendingEmbeddingTargets: op((db, args: { model: string; kinds?: readonly ReadModelListKind[]; limit?: number }): EmbeddingTarget[] => pendingEmbeddingTargets(db, args.model, { ...(args.kinds ? { kinds: args.kinds } : {}), ...(args.limit === undefined ? {} : { limit: args.limit }) })),
  objectEmbeddingStats: op((db, args: { model: string }): ObjectEmbeddingStats => objectEmbeddingStats(db, args.model)),
  semanticSearchRows: op((db, args: { model: string; queryVector: readonly number[]; options?: SemanticSearchOptions }): SemanticSearchRow[] => semanticSearchRowsFromDb(db, args.model, args.queryVector, args.options ?? {})),
  // Index state and metadata (indexState.ts, persistedObjectIds.ts, indexMetadata.ts, statusSnapshot.ts).
  indexedVaultCommit: op((db, _args: Record<string, never>): string | null => indexedVaultCommitFromDb(db)),
  /** Every indexed vault-object id, or null when the index cannot be read at all (READ-2). */
  persistedObjectIds: op((db, _args: Record<string, never>): string[] | null => readablePersistedObjectIdsFromDb(db)),
  objectIdsForKind: op((db, args: { kind: ReadModelListKind }): string[] => readModelIdsForKindFromDb(db, args.kind)),
  indexTableCounts: op((db, _args: Record<string, never>): Record<string, number> => indexMetadataTableCounts(db)),
  indexTableNames: op((db, _args: Record<string, never>): string[] => indexMetadataTableNames(db)),
  countRowsWhereEquals: op((db, args: { table: string; column: string; value: string }): number | null => indexMetadataCountRowsWhereEquals(db, args.table, args.column, args.value)),
  // The integrity check's object files that do not parse (PF9): read and parsed by the owner, findings only.
  validateObjects: op((db, args: { kinds: readonly ObjectKind[] }, owner): ObjectFileValidation => validateScopeObjectFiles(db, args.kinds, owner.files)),
  statusSnapshot: op((db, _args: Record<string, never>, owner): ReadModelStatusSnapshotCore => configuredReadModelStatusSnapshotFromDb(db, owner)),
  /** The developer SQL console: one read-only statement over the read's vaults (READ-4 exempt, never used by app features; SEC-1 scoped). */
  sqlConsole: op((db, args: { sql: string }): SqlConsoleResult[] => readOnlySqlConsoleQuery(db, args.sql)),
} satisfies Record<string, ReadModelOp<never, unknown>>

export type ReadModelOps = typeof readModelOps
export type ReadModelOpName = keyof ReadModelOps
export type ReadModelOpArgs<N extends ReadModelOpName> = Parameters<ReadModelOps[N]['run']>[1]
export type ReadModelOpResult<N extends ReadModelOpName> = ReturnType<ReadModelOps[N]['run']>

const FRESH_OWNER: ReadModelOwnerContext = { schemaStale: false }

/** Runs one registered operation (the index owner's side of every transport). */
export function runReadModelOp<N extends ReadModelOpName>(name: N, db: ReadModelDb, args: ReadModelOpArgs<N>, owner: ReadModelOwnerContext = FRESH_OWNER): ReadModelOpResult<N> {
  const entry = (isReadModelOpName(name) ? readModelOps[name] : undefined) as unknown as ReadModelOp<ReadModelOpArgs<N>, ReadModelOpResult<N>> | undefined
  if (!entry) throw new Error(`Unknown read-model operation: ${String(name)}`)
  return entry.run(db, args, owner)
}

export function isReadModelOpName(name: unknown): name is ReadModelOpName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(readModelOps, name)
}
