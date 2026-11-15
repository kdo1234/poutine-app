import { embeddingTarget } from '../domain/consents'
import { embedOllamaTexts } from './ai'
import { ollamaEmbeddingModelDigest, resolveEmbeddingModelProfile, type EmbeddingModelDigestLookup } from './embeddingModelIdentity'
import { poutineRuntimeLogger } from './logger'
import { mergeFtsAndSemanticSearchRows, type SemanticSearchRow } from './readModel/semanticSearch'
import type { ReadModelGlobalSearchOptions, ReadModelGlobalSearchRow, ReadModelListKind } from './readModel/types'
import { isReadModelUnavailableError, type ReadModelReader } from './readModel/client/types'
import { isAbortError } from '../domain/errors'

/**
 * Read-model semantic query API: embeds the query text with the configured
 * local model and returns cosine top-K rows from the vector store. Returns []
 * whenever semantic search cannot run (no model configured, no index, Ollama
 * unreachable, request aborted) so callers can always treat it as optional.
 *
 * Every typed query that is embedded goes through semanticSearchRows, which
 * holds the J6-1 consent gate (src/domain/embeddingConsent.ts): a query goes
 * to an Ollama on another machine only with consent naming that host, the
 * same rule as background indexing.
 */

export type SemanticSearchDeps = {
  /** The vault's read model (READ-7); null while none is open. */
  readModel: ReadModelReader | null | undefined
  embeddingModel: string
  ollamaBaseUrl: string
  /** Host the user allowed to receive vault text for embedding (Settings → Semantic search); null when none. */
  remoteEmbeddingConsentHost: string | null
  /** Injectable for tests; defaults to the Ollama /api/embed call. */
  embedTexts?: (model: string, texts: string[], signal?: AbortSignal) => Promise<number[][]>
  /** Injectable for tests; defaults to the digest the Ollama server lists for the model (`/api/tags`). */
  modelDigest?: EmbeddingModelDigestLookup
}

export type SemanticSearchQueryOptions = {
  kinds?: readonly ReadModelListKind[]
  limit?: number
  signal?: AbortSignal
}

export async function semanticSearchRows(
  deps: SemanticSearchDeps,
  query: string,
  options: SemanticSearchQueryOptions = {},
): Promise<SemanticSearchRow[]> {
  const model = deps.embeddingModel.trim()
  const trimmedQuery = query.trim()
  const reader = deps.readModel
  if (!model || !trimmedQuery || !reader) return []
  if (!embeddingTarget(deps.ollamaBaseUrl, deps.remoteEmbeddingConsentHost).consented) return []
  const embedTexts = deps.embedTexts ?? ((embedModel, texts, signal) => embedOllamaTexts(embedModel, texts, deps.ollamaBaseUrl, signal))
  try {
    // The model's query task prefix, and the vectors it stored under its identity (AI6).
    const profile = await resolveEmbeddingModelProfile(model, deps.modelDigest ?? ollamaEmbeddingModelDigest(deps.ollamaBaseUrl), options.signal)
    const [queryVector] = await embedTexts(model, [`${profile.queryPrefix}${trimmedQuery}`], options.signal)
    if (!queryVector?.length) return []
    // Vectors travel as number[] (structured-cloneable read-model args).
    return await reader.query('semanticSearchRows', {
      model: profile.identity,
      queryVector: Array.from(queryVector),
      options: {
        ...(options.kinds ? { kinds: options.kinds } : {}),
        ...(options.limit === undefined ? {} : { limit: options.limit }),
        minSimilarity: profile.similarityFloor,
      },
    })
  } catch (error) {
    if (isAbortError(error)) return []
    if (isReadModelUnavailableError(error)) return []
    poutineRuntimeLogger.exception('semantic_search.query_failed', error, { model })
    return []
  }
}

/**
 * Combined keyword + semantic search over the read model, fused by reciprocal
 * rank (k = 60; see mergeFtsAndSemanticSearchRows for the full merge rule).
 */
export async function searchRowsWithSemantic(
  deps: SemanticSearchDeps,
  query: string,
  options: SemanticSearchQueryOptions & { archive?: ReadModelGlobalSearchOptions['archive'] } = {},
): Promise<Array<ReadModelGlobalSearchRow | SemanticSearchRow>> {
  const limit = Math.max(1, Math.floor(options.limit ?? 20))
  const ftsRows = await keywordSearchRows(deps.readModel, query, {
    ...(options.kinds ? { kinds: [...options.kinds] } : {}),
    archive: options.archive ?? 'active',
    limit,
  })
  const semanticRows = await semanticSearchRows(deps, query, options)
  return mergeFtsAndSemanticSearchRows(ftsRows, semanticRows, limit)
}

/** The read model's FTS rows; none while it has no index loaded (a failed query throws). */
async function keywordSearchRows(reader: ReadModelReader | null | undefined, query: string, options: ReadModelGlobalSearchOptions): Promise<ReadModelGlobalSearchRow[]> {
  if (!reader) return []
  try {
    return await reader.query('globalSearchRows', { query, options })
  } catch (error) {
    if (isReadModelUnavailableError(error)) return []
    throw error
  }
}
