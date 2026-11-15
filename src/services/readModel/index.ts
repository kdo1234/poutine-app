export {
  openPoutineIndex,
  unnamedIndexVaultId,
  workspaceIndexSchemaVersion,
  type IndexConnection,
  type IndexLogEntry,
  type PoutineIndex,
  type WorkspaceIndexDelta,
  type WorkspaceSearchDirection,
  type WorkspaceSearchKind,
  type WorkspaceSearchSort,
} from '../sqliteIndex'
export { readModelKindConfigs } from './config'
export { vaultRelativeIndexPath } from './indexPaths'
export { readModelCounters, readModelStatus as getReadModelStatus, resetReadModelCounters } from './debug'
export { deleteReadModelRows, isObjectReadModelKind, upsertReadModelRows } from './indexer'
export { deletePersonIndexRows, personIndexSchemaSql, queryPeopleMentionedIn, queryPeopleWithEmails, queryPersonCandidatesByIds, queryPersonContextPage, queryPersonFullNameHolders, queryPersonIdsForEmail, queryPersonNameMatches, queryPersonRedirects, queryPersonRoster, queryPersonTrackerAccounts, upsertPersonIndexRows, type PersonCandidateRow, type PersonEmailRow, type PersonNameMatches, type PersonTrackerAccountRow } from './personIndex'
export { deleteFileLinkRows, fileLinksSchemaSql, fileLinksTableName, queryFileLinkers, upsertFileLinkRows, type FileLinker } from './fileLinks'
export { deleteObjectRefRows, extractObjectReferenceIds, objectRefsSchemaSql, objectRefsTableName, queryObjectReferrers, upsertObjectRefRows, type ObjectReferrer } from './objectRefs'
export { queryExistingObjectIds, queryMaxColumnValue, queryObjectColumnValues, queryObjectIdsWithTitle, queryObjectTitleCandidates, queryObjectTitleMatches, type ObjectTitleCandidate, type ObjectTitleLookupOptions } from './objectLookups'
export { queryTeamIdsForPerson, queryTeamMemberIds, queryTeamSubteamEdges, teamIndexSchemaSql, teamMemberClosureView, type TeamSubteamEdge } from './teamIndex'
export { extractObjectBodyLinkLines, extractObjectLinkTargets, objectBacklinkField, objectLinkSourceField, queryNoteBacklinks, queryObjectLinksFrom, queryObjectLinksTo, type NoteBacklinkRow, type ObjectLinkRow } from './objectLinks'
export { readablePersistedObjectIdsFromDb, readModelIdsForKindFromDb } from './persistedObjectIds'
export { emptyReadModelListResult, explainReadModelQuery, explainTaskListQueryFromDb, queryAggregateRollup, queryGlobalSearchRowsByIdsFromDb, queryGlobalSearchRowsFromDb, queryListFilterOptions, queryListRows, readModelListQueryKinds } from './queries'
export {
  clearObjectEmbeddings,
  embeddingVectorFromBytes,
  embeddingVectorToBytes,
  ensureObjectEmbeddingSchema,
  normalizedEmbeddingKinds,
  objectEmbeddingStats,
  objectEmbeddingsTableName,
  pendingEmbeddingTargets,
  pruneStaleObjectEmbeddings,
  semanticSearchCandidates,
  upsertObjectEmbeddings,
  type EmbeddingTarget,
  type ObjectEmbeddingStats,
  type ObjectEmbeddingUpsert,
  type SemanticSearchCandidate,
} from './embeddings'
export { mergeFtsAndSemanticSearchRows, semanticSearchRowsFromDb, type SemanticSearchOptions, type SemanticSearchRow } from './semanticSearch'
export { createFtsTableSql, createIndexSql, createJoinTableSql, createTableSql, deriveKindSchema, deriveReadModelSchemaSql, installReadModelSchema, ownerTableColumnNames, ownerTableName, readModelFieldsWithMetadataDefaults, readModelFtsColumnNames, readModelListColumnNames, readModelSortableColumnNames, readModelSourceForKind, titleFoldColumn } from './schema'
export { nestedTransactionRunner, sqlIdentifier, sqlParams, sqlScalarString, tableColumnNames, tableExists, type SqlConnection, type SqlParam, type SqlRow, type SqlValue } from './sqlConnection'
export { readModelDb, sameVaultSql, vaultIdColumn, vaultScopeIds, vaultScopeSql, writeScope, type ReadModelDb, type VaultScope, type VaultWriteDb } from './vaultScope'
export { configuredReadModelStatusSnapshot, configuredReadModelStatusSnapshotFromDb, type ReadModelStatusSnapshot, type ReadModelStatusSnapshotCore } from './statusSnapshot'
export type {
  ListQueryInput,
  ListQueryPage,
  ListQueryResult,
  ListFilterOptionsResult,
  ChatListFilters,
  ChatListRow,
  SourceListFilters,
  SourceListRow,
  NoteListRow,
  PaperListFilters,
  PaperListRow,
  PersonListFilters,
  PersonListRow,
  ProjectListFilters,
  ProjectListRow,
  ReportListRow,
  RoutineListRow,
  ReportListFilters,
  RoutineListFilters,
  CardListFilters,
  CardListRow,
  StudyListFilters,
  StudyListRow,
  TeamListFilters,
  TeamListRow,
  LearndayListFilters,
  LearndayListRow,
  LearnpackListFilters,
  LearnpackListRow,
  ReadModelAggregateGroup,
  ReadModelAggregateOp,
  ReadModelAggregateResult,
  ReadModelCounters,
  ReadModelGlobalSearchOptions,
  ReadModelListFilterOptions,
  ReadModelGlobalSearchRow,
  WorkspaceIndexSearchRow,
  ReadModelListFilters,
  ReadModelListFiltersByKind,
  ReadModelListKind,
  ReadModelListRow,
  ReadModelListRowsByKind,
  ReadModelListSortField,
  ReadModelListSortFieldsByKind,
  ReadModelQueryDiagnostics,
  ReadModelQueryExplainResult,
  ReadModelQueryName,
  ReadModelStatus,
  ReadModelUpdateResult,
  ReadModelValidationIssue,
  ReadModelValidationResult,
  ReadModelValidationScope,
  ReadModelValidationSeverity,
  SqliteFieldConfig,
  SqliteGlobalSearchConfig,
  SqliteIndexConfig,
  SqliteListRowConfig,
  SqliteReadModelKindConfig,
  TaskListFilters,
  TaskListRow,
  TranscriptListFilters,
  TranscriptListRow,
} from './types'
export { validateConfiguredReadModelRows, validateKindReadModelRows, validateReadModel } from './validation'
export { deriveReadModelSchemaVersion, readModelSchemaVersion } from './version'
export { queryObjectAncestorIds, queryObjectDescendantIds, queryObjectSubtreeHeight, selfParentColumn } from './objectHierarchy'
