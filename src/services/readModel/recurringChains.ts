import { compareCodePoints } from '../../domain/compareCodePoints'
import { deriveKindSchema } from './schema'
import { sqlIdentifier } from './sqlConnection'
import { sameVaultSql, vaultScopeSql, type ReadModelDb } from './vaultScope'
import { clamp } from '../../domain/clamp'

// Recurring-task chains (the scheduler's successor step, src/services/routineService.ts).
//
// A chain is every task whose `recurrenceSourceId` names its root, plus the root itself
// (the first occurrence, whose own id is the root). Membership does not depend on the
// recurrence rule: clearing the rule on the newest occurrence keeps it the chain's newest
// member, and a newest member without a rule ends the series (docs/user-guide.md "To stop a
// series"). Archived members never head a chain; they still count as existing occurrences.
//
// Both reads are bounded (READ-1): the heads are a keyset page of at most
// `recurringChainHeadPageLimit` rows, and an occurrence check is one EXISTS over a chain's
// members found through the (vault, recurrenceSourceId) and (vault, id) indexes.

/** The most chain heads one read returns; the scheduler pages with `afterId`. */
export const recurringChainHeadPageLimit = 200

export type RecurringChainHead = {
  /** The chain's newest active member: its rule and status make it due a successor. */
  headId: string
  /** The chain's root id (the head's `recurrenceSourceId`, or its own id). */
  rootId: string
}

const taskTable = () => sqlIdentifier(deriveKindSchema('task').tableName)

/** SQL: the chain root of the task aliased `alias`. */
function chainRootSql(alias: string) {
  return `coalesce(nullif(trim(coalesce(${alias}."recurrenceSourceId", '')), ''), ${alias}."id")`
}

/** SQL: the task aliased `newer` is a later occurrence than `older` (due date, then creation, then id: the order the scheduler always used). */
function laterOccurrenceSql(newer: string, older: string) {
  const due = (alias: string) => `coalesce(${alias}."dueDate", '')`
  const created = (alias: string) => `coalesce(${alias}."createdAt", '')`
  return `(${due(newer)} > ${due(older)} OR (${due(newer)} = ${due(older)} AND (${created(newer)} > ${created(older)} OR (${created(newer)} = ${created(older)} AND ${newer}."id" > ${older}."id"))))`
}

/**
 * The heads of the chains that are due a successor today: the newest active member of each
 * chain, when it still has a recurrence rule and is done or past its due date. Ordered by
 * head id; `afterId` continues after the last head of the previous page.
 */
export function queryRecurringChainHeads({ conn, scope }: ReadModelDb, args: { today: string; afterId?: string; limit?: number }): RecurringChainHead[] {
  const limit = clamp(Math.floor(args.limit ?? recurringChainHeadPageLimit), 1, recurringChainHeadPageLimit)
  const vaults = vaultScopeSql(scope, 'c')
  const table = taskTable()
  // A later active member of c's chain: one found by its recurrenceSourceId, or the root itself (two index seeks).
  const newerMember = (match: string) => `SELECT 1 FROM ${table} m WHERE ${sameVaultSql('m', 'c')} AND ${match} = ${chainRootSql('c')}`
    + ` AND m."id" <> c."id" AND coalesce(m."archived", 0) = 0 AND ${laterOccurrenceSql('m', 'c')}`
  const sql = `SELECT c."id" AS "headId", ${chainRootSql('c')} AS "rootId" FROM ${table} c`
    + ` WHERE ${vaults.sql} AND coalesce(c."archived", 0) = 0 AND c."recurrence" IS NOT NULL AND trim(c."recurrence") <> ''`
    + ` AND (c."status" = 'done' OR (coalesce(c."dueDate", '') <> '' AND c."dueDate" < ?))`
    + ` AND c."id" > ? AND NOT EXISTS (${newerMember('m."recurrenceSourceId"')}) AND NOT EXISTS (${newerMember('m."id"')}) ORDER BY c."id" LIMIT ?`
  return conn.all(sql, [...vaults.params, args.today, args.afterId ?? '', limit])
    .map((row) => ({ headId: String(row.headId), rootId: String(row.rootId) }))
}

/**
 * Whether the chain rooted at `rootId` already has the occurrence of `date`: a member
 * (archived ones too) due that day, or a member that recorded generating it
 * (`recurrenceSuccessorDate`: a deleted occurrence leaves no file, only that marker).
 */
export function queryRecurringOccurrenceTaken({ conn, scope }: ReadModelDb, args: { rootId: string; date: string }): boolean {
  if (!args.rootId || !args.date) return false
  const vaults = vaultScopeSql(scope, 'm')
  const holds = (match: string) => conn.get(`SELECT COUNT(*) AS "count" FROM ${taskTable()} m WHERE ${vaults.sql} AND ${match} = ?`
    + ' AND (m."dueDate" = ? OR m."recurrenceSuccessorDate" = ?)', [...vaults.params, args.rootId, args.date, args.date])
  return Number(holds('m."recurrenceSourceId"')?.count ?? 0) > 0 || Number(holds('m."id"')?.count ?? 0) > 0
}

/** Every occurrence of the chain rooted at `rootId`, the root first when it exists: done and archived ones too ("delete whole series"). */
export function queryRecurringChainMembers({ conn, scope }: ReadModelDb, rootId: string): string[] {
  const vaults = vaultScopeSql(scope)
  // Two seeks, one on each index (READ-1): the root by id, the rest by their recurrenceSourceId.
  const root = conn.all(`SELECT "id" FROM ${taskTable()} WHERE ${vaults.sql} AND "id" = ?`, [...vaults.params, rootId])
  const later = conn.all(`SELECT "id" FROM ${taskTable()} WHERE ${vaults.sql} AND "recurrenceSourceId" = ?`, [...vaults.params, rootId])
  const rows = [...root, ...later.sort((left, right) => compareCodePoints(String(left.id), String(right.id)))]
  return rows.map((row) => String(row.id))
}
