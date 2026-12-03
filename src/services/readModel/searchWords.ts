import { sqlIdentifier } from './sqlConnection'
import { vaultIdColumn, vaultScopeSql, type VaultWriteDb } from './vaultScope'
import type { ReadModelListKind } from './types'

/**
 * The cross-kind word index (SQ1/SQ2 D1): one FTS5 table of every object's title and the rest
 * of its searchable text, with the `porter unicode61 remove_diacritics 2` tokenizer and 2- and
 * 3-character prefix indexes. It answers bm25 relevance (title weighted 10, body 1), quoted
 * phrases, as-you-type prefixes, stemming ("studies" finds "study") and the 1- and 2-character
 * terms the per-kind trigram tables cannot. One table keeps bm25's statistics comparable
 * across kinds.
 *
 * The table is contentless (`content=''`, `contentless_delete=1`): its text is already in the
 * owner rows, and a contentless table returns no column values, so `search_words_key` maps each
 * of its rowids to the object's (vault, kind, id). An entry is replaced by rowid; the key row
 * keeps its rowid across upserts and is what the vault re-key updates.
 */
export const searchWordsTable = 'search_words'
const searchWordsKeyTable = 'search_words_key'
/** The word index's title column weight in bm25 (the body column weighs 1). */
const searchWordsTitleWeight = 10

export function searchWordsSchemaSql(): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS ${sqlIdentifier(searchWordsKeyTable)} ("rowid" INTEGER PRIMARY KEY, ${sqlIdentifier(vaultIdColumn)} TEXT NOT NULL, "kind" TEXT NOT NULL, "id" TEXT NOT NULL, UNIQUE (${sqlIdentifier(vaultIdColumn)}, "kind", "id"));`,
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${sqlIdentifier(searchWordsTable)} USING fts5("title", "body", content='', contentless_delete=1, tokenize='porter unicode61 remove_diacritics 2', prefix='2 3');`,
  ]
}

/** Writes (or replaces) the word-index entry of the `kind` object `id` in the target's vault. */
export function upsertSearchWords({ conn, vaultId }: VaultWriteDb, kind: ReadModelListKind, id: string, text: { title: string; body: string }) {
  const key = conn.get(
    `INSERT INTO ${sqlIdentifier(searchWordsKeyTable)} (${sqlIdentifier(vaultIdColumn)}, "kind", "id") VALUES (?, ?, ?) ON CONFLICT (${sqlIdentifier(vaultIdColumn)}, "kind", "id") DO UPDATE SET "id" = excluded."id" RETURNING "rowid"`,
    [vaultId, kind, id],
  )
  const rowid = Number(key?.rowid)
  conn.run(`DELETE FROM ${sqlIdentifier(searchWordsTable)} WHERE rowid = ?`, [rowid])
  conn.run(`INSERT INTO ${sqlIdentifier(searchWordsTable)} (rowid, "title", "body") VALUES (?, ?, ?)`, [rowid, text.title, text.body])
}

/** Removes the word-index entry of the `kind` object `id` in the target's vault (none: nothing). */
export function deleteSearchWords({ conn, vaultId }: VaultWriteDb, kind: ReadModelListKind, id: string) {
  const vaults = vaultScopeSql(vaultId)
  const key = conn.get(`SELECT "rowid" FROM ${sqlIdentifier(searchWordsKeyTable)} WHERE ${vaults.sql} AND "kind" = ? AND "id" = ?`, [...vaults.params, kind, id])
  if (!key) return
  conn.run(`DELETE FROM ${sqlIdentifier(searchWordsTable)} WHERE rowid = ?`, [Number(key.rowid)])
  conn.run(`DELETE FROM ${sqlIdentifier(searchWordsKeyTable)} WHERE "rowid" = ?`, [Number(key.rowid)])
}

/** The SELECT of one kind's objects (vault_id, id) whose word-index entry matches: binds the FTS5 query, then the kind. */
export function searchWordsMatchSelect(): string {
  return `SELECT swk.${sqlIdentifier(vaultIdColumn)}, swk."id" FROM ${sqlIdentifier(searchWordsTable)} JOIN ${sqlIdentifier(searchWordsKeyTable)} swk ON swk."rowid" = ${sqlIdentifier(searchWordsTable)}.rowid WHERE ${sqlIdentifier(searchWordsTable)} MATCH ? AND swk."kind" = ?`
}

/** The SELECT of every word-index entry (by its key rowid, `rid`) the bound FTS5 query matches, with its bm25 rank (lower is better), rounded to 9 places so float noise between SQLite builds never reorders near-equal ranks (the ORDER BY then breaks the tie). */
export function searchWordsRankSelect(): string {
  const table = sqlIdentifier(searchWordsTable)
  return `SELECT ${table}.rowid AS "rid", round(bm25(${table}, ${searchWordsTitleWeight}.0, 1.0), 9) AS "rank" FROM ${table} WHERE ${table} MATCH ?`
}

/**
 * The joins that give `ownerAlias`'s rows their rank from the materialised `rankedCte`
 * (`searchWordsRankSelect`): the owner's key row by its unique (vault, kind, id), then the rank by
 * the key's integer rowid. Binds the kind. A row the query did not match has a NULL rank.
 */
export function searchWordsRankJoinSql(rankedCte: string, ownerAlias: string): string {
  const key = sqlIdentifier(searchWordsKeyTable)
  return ` LEFT JOIN ${key} rk ON rk.${sqlIdentifier(vaultIdColumn)} = ${ownerAlias}.${sqlIdentifier(vaultIdColumn)} AND rk."kind" = ? AND rk."id" = ${ownerAlias}."id" LEFT JOIN ${rankedCte} gr ON gr."rid" = rk."rowid"`
}
