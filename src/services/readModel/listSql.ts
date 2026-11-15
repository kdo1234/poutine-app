import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import { objectListTitle, objectTitleConfig } from '../../domain/objectTitles'
import { readModelConfigForKind } from './config'
import { listOrder, type ListOrder } from './listOrder'
import { listSqlExtensionForKind } from './listSqlExtensions'
import type { ListFilterDefinition, ListSqlClause, ListSqlContext } from './listSqlExtensionTypes'
import { archiveFilterClause, bool, joinSchema, num, optBool, optNum, optStr, personJoinPreviewRows, readModelTitleColumns, searchTermPredicate, referencePreviewRows, str, type ListPageRow, type ListSqlParam } from './listSqlHelpers'
import { deriveKindSchema, readModelFieldsWithMetadataDefaults, readModelListColumnNames, readModelListBodyField, readModelSortableColumnNames, readModelSourceFieldForKind, readModelStoredSortColumn, readModelStoredTitleSource, storedBodyLengthColumn, storedExcerptColumn, storedTitleColumn } from './schema'
import { sqlIdentifier } from './sqlConnection'
import { isSessionScope, sameVaultSql, vaultIdColumn, vaultScopeIds, vaultScopeOrderSql, vaultScopeSql, type ReadModelDb } from './vaultScope'
import type { ListQueryInput, ReadModelListKind, ReadModelListRow, SqliteFieldConfig, SqliteReadModelKindConfig } from './types'
import { scalarText } from '../../domain/scalarText'
import { trimLeadingAny, trimTrailingAny } from '../../domain/trailingTrim'
import { parseSearchQuery, type SearchTerm } from './searchQuery'

/**
 * The config-driven list query: one builder for every kind's list SQL and
 * list row, derived from the kind's read-model config (config.ts) plus its
 * declared extensions (listSqlExtensions.ts).
 *
 * - WHERE: the archive clause (`archived` / `archive`), the exact id, one
 *   equality filter per `filter: true` column (and `equalityFilters`), the
 *   extension's named filters, then one clause per search term.
 * - Search: the query's terms (searchQuery.ts); each matches the kind's
 *   trigram table (`fts: true` columns) or its word index entry
 *   (searchWords.ts), OR the text of `relatedNameSearch` references.
 * - ORDER BY: pinned first, `listOrder.priorityDesc`, the requested sort
 *   (sortable columns or the extension's sort expressions, else the fallback
 *   column), then the id. A task list takes pinned, urgent and the sort
 *   column from task-list.yaml instead (taskListRules.ts).
 * - Row: the title (`title` config), every list column read by its schema
 *   type (or its `row` override), previews of `listRow.relatedPreviewRows`,
 *   computed columns and the extension's row fields.
 */

export type ListSqlQuery = {
  countSql: string
  rowsSql: string
  params: ListSqlParam[]
  /** The ORDER BY as data: its terms are selected as hidden columns (listOrder.ts). */
  order: ListOrder
}

export type ListWhereSql = { joinSql: string; sql: string; params: ListSqlParam[] }

/** Metadata columns the generic equality filters never cover (archive, pin and id have their own rules). */
const nonEqualityFilterKeys = new Set(['id', 'archived', 'pinned'])
const metadataRowKeys = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived', 'path'])

function kindConfig(kind: ReadModelListKind): SqliteReadModelKindConfig {
  const config = readModelConfigForKind(kind)
  if (!config) throw new Error(`No read-model config for ${kind}.`)
  return config
}

export function listSqlAlias(kind: ReadModelListKind) {
  return kindConfig(kind).alias ?? kind
}

function listContext<K extends ReadModelListKind>(db: ReadModelDb, input: ListQueryInput<K>): ListSqlContext<K> {
  return { db, kind: input.kind, alias: listSqlAlias(input.kind), input, filters: input.filters ?? {} }
}

// ─── WHERE ───

/** The list's JOIN and WHERE SQL for `input` (also the scope of aggregate rollups): the vault scope first. */
export function genericListWhere<K extends ReadModelListKind>(db: ReadModelDb, input: ListQueryInput<K>): ListWhereSql {
  const context = listContext(db, input)
  const { alias, filters } = context
  const values = filters as Record<string, unknown>
  const extension = listSqlExtensionForKind(input.kind)
  const joins: ListSqlClause[] = []
  const clauses: ListSqlClause[] = []
  const add = (clause: ListSqlClause | undefined) => {
    if (clause?.join) joins.push(clause)
    else if (clause?.where) clauses.push(clause)
  }

  const vaults = vaultScopeSql(db.scope, alias)
  add({ where: vaults.sql, params: vaults.params })
  add(extension.archive ? extension.archive(context) : archiveClause(alias, values))
  if (values.id) add({ where: `${alias}."id" = ?`, params: [scalarText(values.id)] })
  const named = (extension.filters ?? {}) as Record<string, ListFilterDefinition<K> | undefined>
  for (const field of equalityFilterFields(input.kind)) {
    if (field.key in named) continue
    add(equalityClause(input.kind, alias, field.key, values[field.key]))
  }
  for (const [key, definition] of Object.entries(named)) {
    add(definition?.(values[key], context))
  }
  const search = parseSearchQuery(input.search ?? '')
  // Text with no term to match (only emoji or punctuation) matches nothing, not everything (FR44).
  if (!search.blank && !search.terms.length) add({ where: '0' })
  for (const term of search.terms) {
    add(searchTermClause(context, term))
  }

  return {
    joinSql: joins.length ? ` ${joins.map((join) => join.join).join(' ')}` : '',
    sql: clauses.length ? ` WHERE ${clauses.map((clause) => clause.where).join(' AND ')}` : '',
    params: [...joins.flatMap((join) => join.params ?? []), ...clauses.flatMap((clause) => clause.params ?? [])],
  }
}

/** The `archive` filter as a clause. */
function archiveClause(alias: string, filters: Record<string, unknown>): ListSqlClause | undefined {
  return archiveFilterClause(alias, typeof filters.archive === 'string' ? filters.archive : undefined)
}

function equalityFilterFields(kind: ReadModelListKind): Array<Pick<SqliteFieldConfig, 'key'>> {
  const fields = readModelFieldsWithMetadataDefaults(kind)
    .filter((field) => field.filter && field.storage !== 'excluded' && field.storage !== 'fts-only' && !nonEqualityFilterKeys.has(field.key))
  return [...fields, ...(kindConfig(kind).equalityFilters ?? []).map((key) => ({ key }))]
}

function equalityClause(kind: ReadModelListKind, alias: string, key: string, value: unknown): ListSqlClause | undefined {
  const column = `${alias}.${sqlIdentifier(key)}`
  if (readModelSourceFieldForKind(kind, key)?.type === 'boolean') {
    return value === undefined ? undefined : { where: `${column} = ?`, params: [value ? 1 : 0] }
  }
  return value ? { where: `${column} = ?`, params: [scalarText(value)] } : undefined
}

// ─── Search ───


/** One search term: the kind's own text (its trigram table and word index entry), OR a related reference's name. */
function searchTermClause<K extends ReadModelListKind>(context: ListSqlContext<K>, term: SearchTerm): ListSqlClause {
  const { db, kind, alias, input } = context
  const extension = listSqlExtensionForKind(kind)
  const own = searchTermPredicate(db, kind, term, `${alias}."${vaultIdColumn}"`, `${alias}."id"`, { words: ['title', 'body'] })
  const matches: ListSqlClause[] = [{ where: own.sql, params: own.params }]
  if (input.includeRelatedNameMatches !== false) {
    for (const field of extension.relatedNameSearch ?? []) {
      const match = relatedNameMatch(context, field, term)
      if (match) matches.push(match)
    }
  }
  const [onlyMatch] = matches
  if (matches.length === 1 && onlyMatch) return onlyMatch
  return { where: `(${matches.map((match) => match.where).join(' OR ')})`, params: matches.flatMap((match) => match.params ?? []) }
}

/** The term matches the text of the object `field` references (a scalar reference or a join field). */
function relatedNameMatch<K extends ReadModelListKind>({ db, kind, alias }: ListSqlContext<K>, field: string, term: SearchTerm): ListSqlClause | undefined {
  const join = deriveKindSchema(kind).joins.find((item) => item.sourceField === field)
  const targetKind = join?.targetKind ?? readModelSourceFieldForKind(kind, field)?.references
  if (!targetKind) throw new Error(`${kind}.${field} is not a reference field.`)
  if (join) {
    const joinAlias = `rel_${field}`
    const owner = `${sameVaultSql(joinAlias, alias)} AND ${joinAlias}.${sqlIdentifier(join.ownerColumn)} = ${alias}."id"`
    const targetMatch = searchTermPredicate(db, targetKind, term, `${joinAlias}."${vaultIdColumn}"`, `${joinAlias}.${sqlIdentifier(join.targetColumn)}`, { words: ['title', 'body'] })
    return { where: `EXISTS (SELECT 1 FROM ${sqlIdentifier(join.tableName)} ${joinAlias} WHERE ${owner} AND ${targetMatch.sql})`, params: targetMatch.params }
  }
  const targetMatch = searchTermPredicate(db, targetKind, term, `${alias}."${vaultIdColumn}"`, `${alias}.${sqlIdentifier(field)}`, { words: ['title', 'body'] })
  return { where: targetMatch.sql, params: targetMatch.params }
}

// ─── ORDER BY and SELECT ───

/** The SQL expression one requested sort field orders by. */
function orderColumnExpression<K extends ReadModelListKind>(
  context: ListSqlContext<K>,
  field: string,
  sortableFields: Set<string>,
  fallbackField: string,
  sortExpressions: Record<string, ((context: ListSqlContext<K>) => string) | undefined>,
  extension: { sortColumn?: (field: string) => string | undefined },
): string {
  const { kind, alias } = context
  const ruleColumn = extension.sortColumn?.(field)
  if (ruleColumn) return `${alias}.${sqlIdentifier(ruleColumn)}`
  // A sort computed from the row is its stored sort key column (indexed with the list order).
  const storedColumn = readModelStoredSortColumn(kind, field)
  if (storedColumn) return `${alias}.${sqlIdentifier(storedColumn)}`
  const expression = sortExpressions[field]
  if (expression) return expression(context)
  return `${alias}.${sqlIdentifier(sortableFields.has(field) ? field : fallbackField)}`
}

function genericListOrder<K extends ReadModelListKind>(context: ListSqlContext<K>): ListOrder {
  const { kind, alias, input } = context
  const config = kindConfig(kind).listOrder ?? {}
  const defaultSort = config.defaultSort ?? { field: 'updatedAt', direction: 'desc' }
  const fallbackField = config.fallbackField ?? defaultSort.field
  const sortableFields = readModelSortableColumnNames(kind)
  const extension = listSqlExtensionForKind(kind)
  const sortExpressions = (extension.sortExpressions ?? {}) as Record<string, ((context: ListSqlContext<K>) => string) | undefined>
  const sort: Array<{ field: string; direction: 'asc' | 'desc' }> = input.sort?.length ? input.sort : [defaultSort]
  const dateFields = new Set(kindConfig(kind).fields.filter((field) => field.dateKind === 'date-only' && !extension.emptyDatesFirst?.includes(field.key)).map((field) => field.key))
  const clauses = sort.flatMap((entry) => {
    const direction = entry.direction === 'asc' ? 'ASC' : 'DESC'
    const column = orderColumnExpression(context, entry.field, sortableFields, fallbackField, sortExpressions, extension)
    // N12: an empty date sorts last in both directions. Descending already puts NULL and '' last (and
    // keeps the date index walk); ascending needs the emptiness as its own leading term.
    const emptyLast = direction === 'ASC' && dateFields.has(entry.field) ? [`(${column} IS NULL OR ${column} = '') ASC`] : []
    return [...emptyLast, `${column} ${direction}`]
  })
  // A session read over several vaults: rows that tie on every term keep the mount order.
  const vaultOrder = vaultScopeOrderSql(context.db.scope, alias)
  const leading = extension.leadingOrder?.(alias) ?? [
    `${alias}."pinned" DESC`,
    ...(config.priorityDesc ?? []).map((field) => `${alias}.${sqlIdentifier(field)} DESC`),
  ]
  return listOrder([
    ...leading,
    ...clauses,
    `${alias}."id" ASC`,
    ...(vaultOrder ? [`${vaultOrder} ASC`] : []),
  ])
}

/** The count and paged rows SQL of `input`'s list (rows bind `LIMIT ? OFFSET ?` after `params`). */
export function genericListSql<K extends ReadModelListKind>(db: ReadModelDb, input: ListQueryInput<K>): ListSqlQuery {
  const context = listContext(db, input)
  const { alias } = context
  const where = genericListWhere(db, input)
  const order = genericListOrder(context)
  const table = `${sqlIdentifier(deriveKindSchema(input.kind).tableName)} ${alias}`
  const computed = Object.entries(listSqlExtensionForKind(input.kind).computedColumns ?? {})
    .map(([name, expression]) => `${expression(alias)} AS ${sqlIdentifier(name)}`)
  // The row's vault scopes its per-row reads (previews, counts); genericListRows takes it off the row.
  const columns = [`${alias}.${sqlIdentifier(vaultIdColumn)}`, ...readModelListColumnNames(input.kind).map((column) => `${alias}.${sqlIdentifier(column)}`), ...computed]
  return {
    countSql: `SELECT COUNT(*) AS count FROM ${table}${where.joinSql}${where.sql}`,
    rowsSql: `SELECT ${columns.join(', ')}${order.select} FROM ${table}${where.joinSql}${where.sql} ${order.sql} LIMIT ? OFFSET ?`,
    params: where.params,
    order,
  }
}

/** A computed column's SQL for `kind` (aggregate fields), or undefined. */
export function listComputedColumnSql(kind: ReadModelListKind, name: string, alias: string) {
  return listSqlExtensionForKind(kind).computedColumns?.[name]?.(alias)
}

// ─── Rows ───

type RowValueReader = (value: unknown, title: string) => unknown

/** How a list column reads into the row: its `row` override, else its schema field type. */
function rowValueReader(field: SqliteFieldConfig, schemaField: Pick<ObjectFieldSchema, 'type' | 'required' | 'default'> | undefined): RowValueReader {
  const optional = field.row === 'optional' || (!schemaField?.required && schemaField?.default === undefined)
  if (field.row === 'title') return (_value, title) => title
  if (field.row === 'string') return str
  if (schemaField?.type === 'boolean') return optional ? optBool : bool
  if (schemaField?.type === 'number') return optional ? optNum : num
  if (optional || schemaField?.type === 'id') return optStr
  const enumDefault = schemaField?.type === 'enum' && schemaField.required && typeof schemaField.default === 'string' ? schemaField.default : undefined
  return enumDefault === undefined ? str : (value) => str(value) || enumDefault
}

/** The preview key of a scalar reference: `projectId` → `project`, `ownerId` → `owner`. */
function previewKey(field: string) {
  return field.replace(/Id$/u, '')
}

type ListRowPlan = {
  /** Row fields read from the SQL row. */
  values: Array<{ key: string; read: RowValueReader }>
  /** Excluded reference lists (`[]` unless previewed). */
  emptyLists: string[]
  /** Reference previews, each loaded for the whole page in one query (row order). */
  previews: Array<{ key: string; load: (db: ReadModelDb, rows: readonly ListPageRow[]) => unknown[] }>
  computed: string[]
  /** The row carries the stored `excerpt` and `bodyLength` (a kind with a list body field: notes, transcripts). */
  excerpt: boolean
  /** The body field a stored title stands for in the title chain (a note's `body`). */
  titleSource: string | undefined
}

const listRowPlans = new Map<ReadModelListKind, ListRowPlan>()

/** What the generic row mapper reads for `kind`, derived once from its config and schema. */
function listRowPlan(kind: ReadModelListKind): ListRowPlan {
  const cached = listRowPlans.get(kind)
  if (cached) return cached
  const config = kindConfig(kind)
  // A body field is never a row field: the row carries the stored excerpt (PF2).
  const bodyField = readModelListBodyField(kind)
  const plan: ListRowPlan = { values: [], emptyLists: [], previews: [], computed: Object.keys(listSqlExtensionForKind(kind).computedColumns ?? {}), excerpt: bodyField !== undefined, titleSource: readModelStoredTitleSource(kind) }
  for (const field of readModelFieldsWithMetadataDefaults(kind)) {
    if (metadataRowKeys.has(field.key) || field.key === 'title' || field.key === bodyField || field.row === false || field.storage === 'fts-only') continue
    const schemaField = readModelSourceFieldForKind(kind, field.key)
    if (field.storage === 'excluded') {
      if (schemaField?.type === 'id[]') plan.emptyLists.push(field.key)
    } else if (field.list) {
      plan.values.push({ key: field.key, read: rowValueReader(field, schemaField) })
    }
  }
  for (const field of config.listRow?.relatedPreviewRows ?? []) {
    if ((config.joins ?? []).includes(field)) {
      const join = joinSchema(kind, field)
      plan.previews.push({ key: field, load: (db, rows) => personJoinPreviewRows(db, join, rows.map((row) => ({ vaultId: row.vaultId, ownerId: str(row.raw.id) }))) })
      continue
    }
    const targetKind = readModelSourceFieldForKind(kind, field)?.references
    if (!targetKind) throw new Error(`${kind}.${field} preview needs a reference field.`)
    plan.previews.push({ key: previewKey(field), load: (db, rows) => referencePreviewRows(db, targetKind, rows.map((row) => ({ vaultId: row.vaultId, id: optStr(row.raw[field]) }))) })
  }
  listRowPlans.set(kind, plan)
  return plan
}

/**
 * The list rows of one page of `kind`'s list query. Every per-row read (reference previews,
 * an extension's computed fields) is one set-based query for the whole page, each row in its
 * own vault, so a page costs a bounded number of statements whatever its size. A row's
 * `vault_id` is not a row field; a session read (an array scope) tags each row with its
 * `vaultId`.
 */
export function genericListRows<K extends ReadModelListKind>(db: ReadModelDb, kind: K, sqlRows: readonly Record<string, unknown>[]): Array<ReadModelListRow<K>> {
  const fallbackVault = vaultScopeIds(db.scope)[0] ?? ''
  const rows: ListPageRow[] = sqlRows.map(({ [vaultIdColumn]: rowVaultId, ...raw }) => ({ vaultId: typeof rowVaultId === 'string' && rowVaultId ? rowVaultId : fallbackVault, raw }))
  const extension = listSqlExtensionForKind(kind)
  const tag = isSessionScope(db.scope)
  if (extension.mapRow) return rows.map((row) => (tag ? { ...extension.mapRow!(row.raw), vaultId: row.vaultId } : extension.mapRow!(row.raw)))
  if (!rows.length) return []
  const plan = listRowPlan(kind)
  const previews = plan.previews.map((preview) => ({ key: preview.key, values: preview.load(db, rows) }))
  const extra = extension.rowFields?.(db, rows) ?? []
  return rows.map(({ raw, vaultId }, position) => {
    const id = str(raw.id)
    const title = objectListTitle(kind, plan.titleSource ? { ...raw, [plan.titleSource]: raw[storedTitleColumn] } : raw)
    const row: Record<string, unknown> = { kind, id, title }
    if (plan.excerpt) {
      row.excerpt = str(raw[storedExcerptColumn])
      row.bodyLength = num(raw[storedBodyLengthColumn])
    }
    for (const { key, read } of plan.values) row[key] = read(raw[key], title)
    for (const key of plan.emptyLists) row[key] = []
    for (const preview of previews) row[preview.key] = preview.values[position]
    for (const name of plan.computed) row[name] = num(raw[name])
    Object.assign(row, {
      createdAt: str(raw.createdAt),
      updatedAt: str(raw.updatedAt),
      path: str(raw.path),
      pinned: bool(raw.pinned),
      archived: bool(raw.archived),
      fields: { ...raw },
    })
    if (extra[position]) Object.assign(row, extra[position])
    if (tag) row.vaultId = vaultId
    return row as ReadModelListRow<K>
  })
}

// ─── Global search title ───

/** SQL: the display title of the `kind` row aliased `alias` (global search, title lookups). */
export function readModelTitleSql(kind: ReadModelListKind, alias: string) {
  const config = objectTitleConfig(kind)
  const columns = readModelTitleColumns(kind)
  const fallback = config.searchFallback ?? config.fallback ?? 'id'
  const fallbackSql = typeof fallback === 'object' ? `'${fallback.text.replaceAll("'", "''")}'` : fallback === 'id' ? `${alias}."id"` : '\'\''
  if (config.join !== undefined) {
    const separator = `'${config.join.replaceAll("'", "''")}'`
    const joined = columns.map((field) => `coalesce(${alias}.${sqlIdentifier(field)}, '')`).join(` || ${separator} || `)
    return `coalesce(nullif(trim(${joined}), ''), ${fallbackSql})`
  }
  return `coalesce(${[...columns.map((field) => `nullif(${alias}.${sqlIdentifier(field)}, '')`), fallbackSql].join(', ')})`
}

/** SQLite's text of a stored scalar (`||` and `coalesce(x, '')`): NULL → null. */
function sqlText(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return scalarText(value)
}

/**
 * `readModelTitleSql` evaluated in TypeScript over an owner row's stored values (the stored
 * title of a body-titled kind included): the title
 * the index folds into `title_fold` at write time, so an exact-title lookup compares a
 * stored column instead of calling a SQL function. Same semantics as the SQL: `trim`
 * removes spaces only, a NULL or '' field is skipped, then the search fallback.
 */
export function readModelTitleText(kind: ReadModelListKind, values: Readonly<Record<string, unknown>>): string {
  const config = objectTitleConfig(kind)
  const fallback = config.searchFallback ?? config.fallback ?? 'id'
  const fallbackText = typeof fallback === 'object' ? fallback.text : fallback === 'id' ? sqlText(values.id) ?? '' : ''
  const columns = readModelTitleColumns(kind)
  if (config.join !== undefined) {
    const joined = trimLeadingAny(trimTrailingAny(columns.map((field) => sqlText(values[field]) ?? '').join(config.join), ' '), ' ')
    return joined || fallbackText
  }
  for (const field of columns) {
    const text = sqlText(values[field])
    if (text !== null && text !== '') return text
  }
  return fallbackText
}
