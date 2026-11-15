import type { SqlValue } from './sqlConnection'

/**
 * The ORDER BY of a read-model list, as data (multi-vault M2).
 *
 * Every list query selects its own ORDER BY terms as hidden `__order_<n>` columns and
 * orders by them; the values are taken off the row (`takeListOrderValues`) and remembered
 * with it (`listRowOrderKey`: the parity snapshots record what SQLite compared). A session
 * read over several vaults is one SQL query (`sessionReadSql.test.ts`), so nothing merges
 * pages in TypeScript.
 */
type ListOrderTerm = { expr: string; direction: 'ASC' | 'DESC'; collate?: 'NOCASE' }
export type ListOrder = {
  /** `ORDER BY …` over the hidden order columns. */
  sql: string
  /** `, <expr> AS "__order_0", …` — append to the list SELECT. */
  select: string
  terms: ListOrderTerm[]
}
export type ListRowOrderKey = { values: SqlValue[]; terms: readonly ListOrderTerm[] }

const orderColumnPrefix = '__order_'

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/u.test(ch)

/**
 * `/^([\s\S]*?)(?:\s+COLLATE\s+(NOCASE))?\s+(ASC|DESC)$/u` as `[expr, collate, direction]`.
 * The direction ends the text; the lazy expression stops at the earliest whitespace that leaves
 * only `COLLATE NOCASE` (when present) and the direction.
 */
export function parseOrderClause(clause: string): [string, string | undefined, 'ASC' | 'DESC'] | null {
  const direction = clause.endsWith('DESC') ? 'DESC' : clause.endsWith('ASC') ? 'ASC' : null
  if (direction === null) return null
  const beforeDirection = clause.slice(0, clause.length - direction.length)
  if (!isSpace(beforeDirection[beforeDirection.length - 1])) return null
  const head = beforeDirection.trimEnd()
  if (head.endsWith('NOCASE') && isSpace(head[head.length - 7])) {
    const beforeCollate = head.slice(0, -6).trimEnd()
    if (beforeCollate.endsWith('COLLATE') && isSpace(beforeCollate[beforeCollate.length - 8])) {
      return [beforeCollate.slice(0, -7).trimEnd(), 'NOCASE', direction]
    }
  }
  return [head, undefined, direction]
}

/** Builds a list order from its SQL clauses (`<expr> [COLLATE NOCASE] ASC|DESC`). */
export function listOrder(clauses: readonly string[]): ListOrder {
  const terms = clauses.map((clause): ListOrderTerm => {
    const match = parseOrderClause(clause.trim())
    if (!match) throw new Error(`Unsupported read-model ORDER BY clause: ${clause}`)
    return { expr: match[0], direction: match[2], ...(match[1] ? { collate: 'NOCASE' as const } : {}) }
  })
  return {
    terms,
    select: terms.map((term, index) => `, ${term.expr} AS "${orderColumnPrefix}${index}"`).join(''),
    sql: `ORDER BY ${terms.map((term, index) => `"${orderColumnPrefix}${index}"${term.collate ? ` COLLATE ${term.collate}` : ''} ${term.direction}`).join(', ')}`,
  }
}

const orderKeys = new WeakMap<object, ListRowOrderKey>()

/** Removes the hidden order columns from a raw SQL row and returns their values. */
export function takeListOrderValues(row: Record<string, unknown>, order: ListOrder): SqlValue[] {
  return order.terms.map((_term, index) => {
    const column = `${orderColumnPrefix}${index}`
    const value = row[column] as SqlValue
    delete row[column]
    return value ?? null
  })
}

export function rememberListRowOrderKey(row: object, key: ListRowOrderKey) {
  orderKeys.set(row, key)
}

/** The SQL sort values a list row was ordered by (undefined for rows not from a read-model list query). */
export function listRowOrderKey(row: object): ListRowOrderKey | undefined {
  return orderKeys.get(row)
}
