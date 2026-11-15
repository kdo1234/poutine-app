import { joinSchema } from './listSqlHelpers'
import { sqlIdentifier, type SqlParam } from './sqlConnection'
import { vaultScopeSql, type ReadModelDb } from './vaultScope'
import type { ReadModelListKind } from './types'
import { normalizedTags } from '../../domain/taskNoteTags'
import { readModelKindConfigs } from './config'
import { clamp } from '../../domain/clamp'

/** The kinds whose `tags` field is a tags join (task, note and card). */
const taggedKinds: readonly ReadModelListKind[] = readModelKindConfigs
  .filter((config) => (config.joins ?? []).includes('tags'))
  .map((config) => config.kind)

export type TagSuggestion = { tag: string; count: number }

/**
 * The tags in use that start with `prefix` (any case, without its #), most used first: the
 * quick-add `#` popup's rows (docs/quick-add-design.md). One GROUP BY over the tags joins of
 * the read's vaults; a prefix is a range on the joins' (tag, owner) index, since the tags are
 * stored in lower case.
 */
export function queryTagSuggestions(db: ReadModelDb, args: { prefix: string; limit: number }): TagSuggestion[] {
  const prefix = normalizedTags([args.prefix])[0] ?? ''
  const limit = clamp(Math.floor(args.limit), 1, 50)
  const params: SqlParam[] = []
  const branches = taggedKinds.map((kind) => {
    const join = joinSchema(kind, 'tags')
    const scope = vaultScopeSql(db.scope, 'tg')
    const tag = `tg.${sqlIdentifier(join.targetColumn)}`
    params.push(...scope.params, prefix, `${prefix}\uffff`)
    return `SELECT ${tag} AS "tag" FROM ${sqlIdentifier(join.tableName)} tg WHERE ${scope.sql} AND ${tag} >= ? AND ${tag} < ?`
  })
  params.push(limit)
  return db.conn.all(
    `SELECT "tag", COUNT(*) AS "count" FROM (${branches.join(' UNION ALL ')}) GROUP BY "tag" ORDER BY "count" DESC, "tag" LIMIT ?`,
    params,
  ).map((row) => ({ tag: String(row.tag), count: Number(row.count) }))
}
