import { archiveFilterClause } from './listSqlHelpers'
import { deriveKindSchema, ownerRowidColumn, readModelEmbeddingSourceColumns } from './schema'
import { embeddingChunks, embeddingMaxChunks, embeddingSourceHashColumn, embeddingSourceTextFromColumns } from './embeddingSource'
import { unknownScalarText } from '../../domain/unknownText'
import { isSqlBlob, sqlIdentifier, tableExists, type SqlConnection, type SqlParam } from './sqlConnection'
import { readModelListQueryKinds } from './queries'
import { sameVaultSql, vaultScopeSql, type ReadModelDb, type VaultWriteDb } from './vaultScope'
import type { ReadModelListKind } from './types'
import { sqlInList } from './sqlInList'
import { compareCodePoints } from '../../domain/compareCodePoints'

/**
 * Local semantic-search vector store.
 *
 * The device index loads no SQLite extension (node:sqlite on the desktop, the
 * system SQLite under the iOS owner), so there is no sqlite-vec. Each object's
 * embedded text (embeddingSource.ts) is cut into at most 8 overlapping windows and
 * every window's vector is one row of `object_embeddings`, keyed (vault, kind, id,
 * model, chunk), as a Float32 BLOB (AI6, D5). Semantic search scans the model's
 * vectors in one statement, keeps an object's best window (object score = max chunk
 * similarity) and a heap of the top K, while the vectors are at most 50,000 rows
 * (an ANN index, sqlite-vec, is Tier 3).
 *
 * Incremental embedding compares stored columns in SQL (PF6): the owner row's
 * `embedding_hash` (the sha256 of the embedded text, written at index time) against
 * chunk 0's `sourceHash` for the same model identity (the embedding pipeline's
 * `embeddingModelProfile`: model name, digest and dimension), so a text, model,
 * digest or dimension change re-embeds. Pending targets are one anti-join per kind
 * with a LIMIT; stats are two COUNT(*)s. No read hashes text.
 */

export const objectEmbeddingsTableName = 'object_embeddings'

/** The most vector rows semantic search brute-forces (PF6); above it the scan stops at this many (Tier 3: sqlite-vec). */
const semanticSearchVectorCap = 50_000

export type EmbeddingTarget = {
  kind: ReadModelListKind
  id: string
  /** The windows to embed, in order: vector n is chunk n. */
  chunks: string[]
  sourceHash: string
}

export type ObjectEmbeddingUpsert = {
  kind: ReadModelListKind
  id: string
  sourceHash: string
  /** One vector per chunk, in chunk order. */
  vectors: ReadonlyArray<readonly number[]>
}

export type SemanticSearchCandidate = {
  vaultId: string
  kind: ReadModelListKind
  id: string
  similarity: number
}

export type ObjectEmbeddingStats = {
  embedded: number
  pending: number
  total: number
}

const embeddingColumns = ['vault_id', 'kind', 'id', 'model', 'chunk', 'sourceHash', 'embedding']

/**
 * Creates the vector table; the index owner runs it when it opens the database (never a read).
 * The vectors are derived data: a table of another shape (the one-vector-per-object table
 * before AI6) is dropped and rebuilt, never migrated.
 */
export function ensureObjectEmbeddingSchema(conn: SqlConnection) {
  const table = sqlIdentifier(objectEmbeddingsTableName)
  const columns = conn.all(`PRAGMA table_info(${table})`).map((row) => String(row.name))
  if (columns.length && columns.join(',') !== embeddingColumns.join(',')) conn.exec(`DROP TABLE ${table}`)
  conn.exec(`CREATE TABLE IF NOT EXISTS ${table} (
    "vault_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "chunk" INTEGER NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "embedding" BLOB NOT NULL,
    PRIMARY KEY ("vault_id", "kind", "id", "model", "chunk")
  );
  CREATE INDEX IF NOT EXISTS "idx_object_embeddings_model" ON ${table} ("vault_id", "model", "kind");`)
}

export function embeddingVectorToBytes(vector: readonly number[]): Uint8Array {
  const floats = new Float32Array(vector)
  return new Uint8Array(floats.buffer.slice(0))
}

export function embeddingVectorFromBytes(bytes: Uint8Array): Float32Array {
  const aligned = bytes.byteLength - (bytes.byteLength % 4)
  const copy = bytes.slice(0, aligned)
  return new Float32Array(copy.buffer, 0, aligned / 4)
}

export function cosineSimilarity(left: ArrayLike<number>, right: ArrayLike<number>): number {
  const length = Math.min(left.length, right.length)
  if (length === 0) return 0
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < length; index += 1) {
    const l = left[index] ?? 0
    const r = right[index] ?? 0
    dot += l * r
    leftNorm += l * l
    rightNorm += r * r
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))
}

export function normalizedEmbeddingKinds(kinds?: readonly ReadModelListKind[]): ReadModelListKind[] {
  const supported = new Set<ReadModelListKind>(readModelListQueryKinds)
  const requested = kinds?.length ? kinds : readModelListQueryKinds
  return requested.filter((kind, index, all) => supported.has(kind) && all.indexOf(kind) === index)
}

/** The kinds with embedded text, with their owner table (`embedding_hash` is a stored column of each). */
function embeddingKinds(kinds?: readonly ReadModelListKind[]) {
  return normalizedEmbeddingKinds(kinds)
    .map((kind) => ({ kind, table: deriveKindSchema(kind).tableName, columns: readModelEmbeddingSourceColumns(kind) }))
    .filter((entry) => entry.columns.length > 0)
}

/** SQL: `kind`'s owner rows (alias `o`) with embedded text in `db`'s vaults, LEFT JOINed with their current chunk 0 for `model` (alias `e`). */
function ownerEmbeddingJoinSql(db: ReadModelDb, kind: ReadModelListKind, table: string, model: string) {
  const vaults = vaultScopeSql(db.scope, 'o')
  const hash = sqlIdentifier(embeddingSourceHashColumn)
  return {
    sql: `FROM ${sqlIdentifier(table)} o LEFT JOIN ${sqlIdentifier(objectEmbeddingsTableName)} e ON ${sameVaultSql('e', 'o')} AND e."kind" = ? AND e."id" = o."id" AND e."model" = ? AND e."chunk" = 0 AND e."sourceHash" = o.${hash} WHERE ${vaults.sql} AND o.${hash} != ''`,
    params: [kind, model, ...vaults.params] as SqlParam[],
  }
}

/**
 * Objects that still need vectors for `model` (a model identity): no current chunk 0 (none,
 * another text hash or another model). One anti-join per kind with a LIMIT, then the text of
 * just those objects, by rowid (the only read of whole texts: what is about to be embedded).
 */
export function pendingEmbeddingTargets(
  db: ReadModelDb,
  model: string,
  options: { kinds?: readonly ReadModelListKind[]; limit?: number } = {},
): EmbeddingTarget[] {
  if (!model.trim()) return []
  const limit = Math.max(1, Math.floor(options.limit ?? 64))
  const targets: EmbeddingTarget[] = []
  for (const { kind, table, columns } of embeddingKinds(options.kinds)) {
    if (!tableExists(db.conn, table)) continue
    const join = ownerEmbeddingJoinSql(db, kind, table, model)
    const pending = db.conn.all(`SELECT o."id" AS "id", o.${sqlIdentifier(ownerRowidColumn)} AS "rowid", o.${sqlIdentifier(embeddingSourceHashColumn)} AS "sourceHash" ${join.sql} AND e."id" IS NULL LIMIT ?`, [...join.params, limit - targets.length])
    if (!pending.length) continue
    const texts = embeddingTexts(db, kind, table, columns, pending.map((row) => Number(row.rowid)))
    for (const row of pending) {
      const chunks = embeddingChunks(texts.get(Number(row.rowid)) ?? '')
      if (chunks.length) targets.push({ kind, id: unknownScalarText(row.id), chunks, sourceHash: unknownScalarText(row.sourceHash) })
    }
    if (targets.length >= limit) break
  }
  return targets
}

/** The embedded text of the `kind` objects with these owner rowids: from the FTS table (it holds FTS-only text too), or a chat's row. */
function embeddingTexts(db: ReadModelDb, kind: ReadModelListKind, table: string, columns: readonly string[], rowids: readonly number[]) {
  const fts = deriveKindSchema(kind).fts
  const source = fts && tableExists(db.conn, fts.tableName) ? { table: fts.tableName, rowid: 'rowid' } : { table, rowid: ownerRowidColumn }
  const vaults = vaultScopeSql(db.scope)
  const rows = sqlInList(db.conn, `SELECT ${sqlIdentifier(source.rowid)} AS "rowid", ${columns.map(sqlIdentifier).join(', ')} FROM ${sqlIdentifier(source.table)} WHERE ${vaults.sql} AND ${sqlIdentifier(source.rowid)}`, rowids, { params: vaults.params })
  return new Map(rows.map((row) => [Number(row.rowid), embeddingSourceTextFromColumns(columns.map((column) => unknownScalarText(row[column])))]))
}

/** Removes the vault's embeddings whose source object no longer exists (one DELETE per kind). Returns the count removed. */
export function pruneStaleObjectEmbeddings(target: VaultWriteDb, options: { kinds?: readonly ReadModelListKind[] } = {}): number {
  const { conn, vaultId } = target
  const vectors = sqlIdentifier(objectEmbeddingsTableName)
  let removed = 0
  for (const { kind, table } of embeddingKinds(options.kinds)) {
    const owner = tableExists(conn, table) ? `SELECT 1 FROM ${sqlIdentifier(table)} o WHERE ${sameVaultSql('o', vectors)} AND o."id" = ${vectors}."id"` : 'SELECT 1 WHERE 0'
    const vaults = vaultScopeSql(vaultId)
    const stale = `${vaults.sql} AND "kind" = ? AND NOT EXISTS (${owner})`
    const objects = conn.get(`SELECT COUNT(DISTINCT "id") AS "count" FROM ${vectors} WHERE ${stale}`, [...vaults.params, kind])
    conn.run(`DELETE FROM ${vectors} WHERE ${stale}`, [...vaults.params, kind])
    removed += Number(objects?.count ?? 0)
  }
  return removed
}

/** Writes each object's chunk vectors for `model`, replacing the chunks it had. */
export function upsertObjectEmbeddings({ conn, vaultId }: VaultWriteDb, model: string, rows: readonly ObjectEmbeddingUpsert[]) {
  if (!rows.length) return
  const table = sqlIdentifier(objectEmbeddingsTableName)
  conn.transaction(() => {
    for (const row of rows) {
      conn.run(`DELETE FROM ${table} WHERE "vault_id" = ? AND "kind" = ? AND "id" = ? AND "model" = ?`, [vaultId, row.kind, row.id, model])
      row.vectors.slice(0, embeddingMaxChunks).forEach((vector, chunk) => {
        conn.run(
          `INSERT INTO ${table} ("vault_id", "kind", "id", "model", "chunk", "sourceHash", "embedding") VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [vaultId, row.kind, row.id, model, chunk, row.sourceHash, embeddingVectorToBytes(vector)],
        )
      })
    }
  })
}

export function clearObjectEmbeddings({ conn, vaultId }: VaultWriteDb) {
  conn.run(`DELETE FROM ${sqlIdentifier(objectEmbeddingsTableName)} WHERE "vault_id" = ?`, [vaultId])
}

/** Coverage for `model`: two COUNT(*)s over the kinds' owner rows (objects with text, and those with a current vector). */
export function objectEmbeddingStats(db: ReadModelDb, model: string, options: { kinds?: readonly ReadModelListKind[] } = {}): ObjectEmbeddingStats {
  const branches = embeddingKinds(options.kinds).filter((entry) => tableExists(db.conn, entry.table)).map((entry) => ownerEmbeddingJoinSql(db, entry.kind, entry.table, model))
  if (!branches.length) return { embedded: 0, pending: 0, total: 0 }
  const count = (where: string) => Number(db.conn.get(
    `SELECT ${branches.map((branch) => `(SELECT COUNT(*) ${branch.sql}${where})`).join(' + ')} AS "count"`,
    branches.flatMap((branch) => branch.params),
  )?.count ?? 0)
  const total = count('')
  const embedded = count(' AND e."id" IS NOT NULL')
  return { embedded, pending: total - embedded, total }
}

/** The semantic order (negative: `left` ranks first): similarity, then kind, id and vault, so ties are deterministic. */
function candidateOrder(left: SemanticSearchCandidate, right: SemanticSearchCandidate): number {
  return right.similarity - left.similarity
    || compareCodePoints(left.kind, right.kind)
    || compareCodePoints(left.id, right.id)
    || compareCodePoints(left.vaultId, right.vaultId)
}

/** A bounded heap of the K best candidates, the worst at the root (a tie at the boundary goes by `candidateOrder` too). */
function pushTopK(heap: SemanticSearchCandidate[], candidate: SemanticSearchCandidate, k: number) {
  const worse = (left: number, right: number) => {
    const a = heap[left]
    const b = heap[right]
    return a !== undefined && b !== undefined && candidateOrder(a, b) > 0
  }
  const swap = (left: number, right: number) => {
    const a = heap[left]
    const b = heap[right]
    if (a === undefined || b === undefined) return
    heap[left] = b
    heap[right] = a
  }
  if (heap.length < k) {
    heap.push(candidate)
    for (let index = heap.length - 1; index > 0;) {
      const parent = (index - 1) >> 1
      if (!worse(index, parent)) break
      swap(parent, index)
      index = parent
    }
    return
  }
  const root = heap[0]
  if (!root || candidateOrder(candidate, root) >= 0) return
  heap[0] = candidate
  for (let index = 0; ;) {
    const left = index * 2 + 1
    const right = left + 1
    let worst = index
    if (left < heap.length && worse(left, worst)) worst = left
    if (right < heap.length && worse(right, worst)) worst = right
    if (worst === index) break
    swap(worst, index)
    index = worst
  }
}

/** How far below the best hit a semantic hit may fall (SQ5). */
const semanticSimilarityBand = 0.12

/**
 * Cosine top-K objects for `model` in `db`'s vaults, restricted to `kinds`: one scan of the
 * model's vectors (at most `semanticSearchVectorCap`), each object scored by its best chunk.
 * An object is keyed by its vault, kind and id (SQ3 D6: never one vault's row for another's),
 * and only the objects the archive option shows are scanned (SQ4 D7: the same archive clause as
 * keyword search, in SQL before the top K, so an archived object neither shows nor takes a slot).
 */
export function semanticSearchCandidates(
  { conn, scope }: ReadModelDb,
  model: string,
  queryVector: ArrayLike<number>,
  options: { kinds?: readonly ReadModelListKind[]; limit?: number; archive?: SemanticSearchArchive; minSimilarity?: number } = {},
): SemanticSearchCandidate[] {
  const kinds = normalizedEmbeddingKinds(options.kinds).filter((kind) => tableExists(conn, deriveKindSchema(kind).tableName))
  if (!kinds.length || !model.trim() || queryVector.length === 0) return []
  const limit = Math.max(1, Math.floor(options.limit ?? 20))
  const archive = options.archive ?? 'active'
  const vectors = sqlIdentifier(objectEmbeddingsTableName)
  const params: SqlParam[] = []
  const branches = kinds.map((kind) => {
    const vaults = vaultScopeSql(scope, 'e')
    params.push(...vaults.params, model, kind)
    const archiveClause = archiveFilterClause('o', archive)
    const archived = archiveClause ? ` AND ${archiveClause.where}` : ''
    if (archiveClause) params.push(...archiveClause.params)
    return `SELECT e."vault_id" AS "vault_id", e."kind" AS "kind", e."id" AS "id", e."embedding" AS "embedding" FROM ${vectors} e JOIN ${sqlIdentifier(deriveKindSchema(kind).tableName)} o ON ${sameVaultSql('o', 'e')} AND o."id" = e."id" WHERE ${vaults.sql} AND e."model" = ? AND e."kind" = ?${archived}`
  })
  const rows = conn.all(`${branches.join(' UNION ALL ')} LIMIT ?`, [...params, semanticSearchVectorCap])
  const keyed: Array<{ vaultId: string; kind: ReadModelListKind; id: string }> = []
  const blobs: Uint8Array[] = []
  for (const row of rows) {
    if (!isSqlBlob(row.embedding)) continue
    keyed.push({ vaultId: unknownScalarText(row.vault_id), kind: unknownScalarText(row.kind) as ReadModelListKind, id: unknownScalarText(row.id) })
    blobs.push(row.embedding)
  }
  const similarities = cosineScan(packEmbeddingVectors(blobs, queryVector.length), queryVector)
  // One pass keeps each object's best chunk.
  const best = new Map<string, SemanticSearchCandidate>()
  keyed.forEach((object, index) => {
    const similarity = similarities[index] ?? 0
    const key = searchObjectKey(object)
    const current = best.get(key)
    if (!current || similarity > current.similarity) best.set(key, { ...object, similarity })
  })
  // SQ5: only hits near the best one and above the model's catalog floor stay.
  let bestSimilarity = -Infinity
  for (const candidate of best.values()) bestSimilarity = Math.max(bestSimilarity, candidate.similarity)
  const floor = Math.max(bestSimilarity - semanticSimilarityBand, options.minSimilarity ?? 0)
  return topSemanticCandidates([...best.values()].filter((candidate) => candidate.similarity >= floor), limit)
}

/**
 * The vectors as one contiguous Float32Array of `blobs.length` rows of `dimension` floats (SQ11):
 * one allocation for the whole scan instead of a copy per vector. A shorter vector is padded with
 * zeros and a longer one cut to `dimension` (a model's vectors all have its one dimension).
 */
export function packEmbeddingVectors(blobs: readonly Uint8Array[], dimension: number): Float32Array {
  const packed = new Float32Array(blobs.length * dimension)
  const bytes = new Uint8Array(packed.buffer)
  blobs.forEach((blob, row) => {
    const length = Math.min(blob.byteLength - (blob.byteLength % 4), dimension * 4)
    bytes.set(blob.subarray(0, length), row * dimension * 4)
  })
  return packed
}

/** The cosine of `query` with each row of `packed` (rows of `query.length` floats), the query's norm taken once (SQ11). */
export function cosineScan(packed: Float32Array, query: ArrayLike<number>): Float64Array {
  const dimension = query.length
  const rows = dimension ? Math.floor(packed.length / dimension) : 0
  const similarities = new Float64Array(rows)
  let queryNorm = 0
  for (let index = 0; index < dimension; index += 1) queryNorm += (query[index] ?? 0) ** 2
  if (queryNorm === 0) return similarities
  queryNorm = Math.sqrt(queryNorm)
  for (let row = 0, offset = 0; row < rows; row += 1, offset += dimension) {
    let dot = 0
    let norm = 0
    for (let index = 0; index < dimension; index += 1) {
      const value = packed[offset + index] ?? 0
      dot += (query[index] ?? 0) * value
      norm += value * value
    }
    similarities[row] = norm === 0 ? 0 : dot / (queryNorm * Math.sqrt(norm))
  }
  return similarities
}

/** The `k` most similar candidates, best first (ties: kind, id, vault), through a bounded min-heap: O(n log k), never a sort of all n (SQ11). */
export function topSemanticCandidates(candidates: Iterable<SemanticSearchCandidate>, k: number): SemanticSearchCandidate[] {
  if (k <= 0) return []
  const heap: SemanticSearchCandidate[] = []
  for (const candidate of candidates) pushTopK(heap, candidate, k)
  return heap.sort(candidateOrder)
}

/** The archive option of a semantic search: keyword search's (`active` by default). */
export type SemanticSearchArchive = 'active' | 'withArchived' | 'archived'

/** The one key of a search result object (SQ3 D6): vault, kind and id; results are never merged across vaults. */
export function searchObjectKey(object: { vaultId?: string; kind: string; id: string }): string {
  return `${object.vaultId ?? ''}:${object.kind}:${object.id}`
}
