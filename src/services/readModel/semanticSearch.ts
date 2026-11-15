import { isSessionScope, type ReadModelDb } from './vaultScope'
import { searchObjectKey, semanticSearchCandidates, type SemanticSearchArchive } from './embeddings'
import { queryGlobalSearchRowsByIdsFromDb } from './queries'
import type { ReadModelGlobalSearchRow, ReadModelListKind } from './types'
import { compareCodePoints } from '../../domain/compareCodePoints'

export type SemanticSearchRow = ReadModelGlobalSearchRow & { similarity: number }

export type SemanticSearchOptions = {
  kinds?: readonly ReadModelListKind[]
  limit?: number
  /** Default `active`: archived objects are left out before the top K (SQ4). */
  archive?: SemanticSearchArchive
  /** The model's catalog floor (SQ5): a hit needs cosine of at least max(best - 0.12, this). */
  minSimilarity?: number
}

/**
 * Cosine top-K semantic rows for a pre-embedded query vector, hydrated into
 * the global-search row shape and ordered by descending similarity
 * (ties: kind, then id, for determinism).
 */
export function semanticSearchRowsFromDb(
  db: ReadModelDb,
  model: string,
  queryVector: ArrayLike<number>,
  options: SemanticSearchOptions = {},
): SemanticSearchRow[] {
  const candidates = semanticSearchCandidates(db, model, queryVector, options)
  if (!candidates.length) return []
  // Keyed and hydrated per vault (SQ3): the same id in two vaults is two objects.
  const similarityByKey = new Map(candidates.map((candidate) => [searchObjectKey(candidate), candidate.similarity]))
  const idsByVaultKind = new Map<string, { vaultId: string; kind: ReadModelListKind; ids: string[] }>()
  for (const candidate of candidates) {
    const group = `${candidate.vaultId}:${candidate.kind}`
    const entry = idsByVaultKind.get(group) ?? { vaultId: candidate.vaultId, kind: candidate.kind, ids: [] }
    entry.ids.push(candidate.id)
    idsByVaultKind.set(group, entry)
  }
  const tag = isSessionScope(db.scope)
  const rows: SemanticSearchRow[] = []
  for (const { vaultId, kind, ids } of idsByVaultKind.values()) {
    for (const row of queryGlobalSearchRowsByIdsFromDb({ ...db, scope: vaultId }, kind, ids)) {
      rows.push({ ...row, ...(tag ? { vaultId } : {}), similarity: similarityByKey.get(searchObjectKey({ vaultId, kind, id: row.id })) ?? 0 })
    }
  }
  return rows.sort((left, right) =>
    right.similarity - left.similarity
    || compareCodePoints(left.kind, right.kind)
    || compareCodePoints(left.id, right.id)
    || compareCodePoints(left.vaultId ?? '', right.vaultId ?? ''))
}

/** The reciprocal-rank-fusion constant (X4, D3): a row at rank r in a list scores 1 / (k + r). */
const rankFusionK = 60

/**
 * Merge rule for combined keyword + semantic search (reciprocal rank fusion, k = 60):
 *
 * 1. A row scores the sum of 1 / (60 + rank) over each list it is in (rank counts from 1, in the
 *    order the FTS query returned and by descending cosine similarity); no score is compared
 *    across the two lists' own scales.
 * 2. Rows sort by descending score; a tie keeps the FTS rows first (their list order), then the
 *    semantic-only rows (list order, which is similarity then kind, id).
 * 3. Duplicates are removed by (vault, kind, id), never across vaults (SQ3); the FTS occurrence wins.
 * 4. The merged list is truncated to `limit`.
 */
export function mergeFtsAndSemanticSearchRows<T extends ReadModelGlobalSearchRow>(
  ftsRows: readonly T[],
  semanticRows: readonly SemanticSearchRow[],
  limit: number,
): Array<T | SemanticSearchRow> {
  const rowCount = Math.max(0, Math.floor(limit))
  if (rowCount === 0) return []
  const fused = new Map<string, { row: T | SemanticSearchRow; score: number; order: number }>()
  const add = (row: T | SemanticSearchRow, rank: number) => {
    const key = searchObjectKey(row)
    const score = 1 / (rankFusionK + rank)
    const known = fused.get(key)
    if (known) known.score += score
    else fused.set(key, { row, score, order: fused.size })
  }
  ftsRows.forEach((row, index) => add(row, index + 1))
  semanticRows.forEach((row, index) => add(row, index + 1))
  return [...fused.values()]
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .slice(0, rowCount)
    .map((entry) => entry.row)
}
