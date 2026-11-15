import { explainTaskListQueryFromDb } from './queries'
import { indexUnavailableStatusMessage } from './readFailures'
import { readModelStatus } from './debug'
import { deriveKindSchema } from './schema'
import { readModelKindConfigs } from './config'
import { sqlIdentifier } from './sqlConnection'
import { validateConfiguredReadModelRows } from './validation'
import { vaultScopeSql, type ReadModelDb } from './vaultScope'
import type { ReadModelQueryExplainResult, ReadModelStatus, ReadModelValidationResult } from './types'
import { logRuntimeError } from '../logger'

export type ReadModelStatusSnapshot = {
  status: ReadModelStatus
  counts: Record<string, number>
  validation: ReadModelValidationResult
  explain: ReadModelQueryExplainResult | null
}

/** Per-table row counts, validation and a task-list query plan for the read's vaults (the `statusSnapshot` operation). */
export type ReadModelStatusSnapshotCore = {
  /** The owner's index is new or rebuilt and not yet persisted. */
  stale: boolean
  counts: Record<string, number>
  validation: ReadModelValidationResult
  explain: ReadModelQueryExplainResult | null
}

export function configuredReadModelStatusSnapshotFromDb(db: ReadModelDb, owner: { schemaStale?: boolean } = {}): ReadModelStatusSnapshotCore {
  return {
    stale: owner.schemaStale === true,
    counts: configuredTableNames().reduce<Record<string, number>>((acc, tableName) => ({ ...acc, [tableName]: countRows(db, tableName) }), {}),
    validation: validateConfiguredReadModelRows(db),
    explain: explainTaskListQueryFromDb(db, {
      kind: 'task',
      search: '',
      filters: { archive: 'active' },
      sort: [{ field: 'updatedAt', direction: 'desc' }],
      page: { limit: 25, offset: 0 },
      explain: true,
    }),
  }
}

/** The read model's status snapshot: `core` from the read-model client, or null when the index is unavailable. */
export function configuredReadModelStatusSnapshot(vaultPath: string, core: ReadModelStatusSnapshotCore | null): ReadModelStatusSnapshot {
  const status = readModelStatus(vaultPath, {
    ready: Boolean(core),
    stale: Boolean(core?.stale),
    lastError: core ? undefined : indexUnavailableStatusMessage,
  })
  if (!core) {
    return {
      status,
      counts: configuredTableNames().reduce<Record<string, number>>((acc, tableName) => ({ ...acc, [tableName]: 0 }), {}),
      validation: { ok: false, issues: [{ severity: 'error', code: 'index-unavailable', message: indexUnavailableStatusMessage }] },
      explain: null,
    }
  }
  return { status, counts: core.counts, validation: core.validation, explain: core.explain }
}

function configuredTableNames() {
  return readModelKindConfigs.flatMap((config) => {
    const schema = deriveKindSchema(config.kind)
    return [
      schema.tableName,
      ...schema.joins.map((join) => join.tableName),
      ...(schema.fts ? [schema.fts.tableName] : []),
    ]
  })
}

function countRows({ conn, scope }: ReadModelDb, tableName: string) {
  try {
    const vaults = vaultScopeSql(scope)
    return Number(conn.get(`SELECT COUNT(*) AS "count" FROM ${sqlIdentifier(tableName)} WHERE ${vaults.sql}`, vaults.params)?.count ?? 0)
  } catch (error) {
    logRuntimeError('index.status_count_read_failed', error)
    return 0
  }
}
