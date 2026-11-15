import { catalogEmbeddingModel, embeddingModelProfile, ollamaModelKey, type EmbeddingModelProfile } from '../domain/onDeviceModels'
import { listOllamaModels, ServerConnectionError } from './ai'
import { isAbortError } from '../domain/errors'
import { nowMs } from '../domain/dateKeys'

/**
 * The embedding model identity both the embedding pipeline and semantic search key vectors by
 * (AI6). A catalog model's identity comes from the catalog. A model the catalog does not know
 * is keyed by the digest its Ollama server reports, so pulling new weights under the same name
 * re-embeds instead of mixing old and new vectors.
 */

/** The digest the embedding server reports for `model`, undefined when it does not list it. */
export type EmbeddingModelDigestLookup = (model: string, signal?: AbortSignal) => Promise<string | undefined>

const digestCacheMs = 60_000
const digestCache = new Map<string, { at: number; digest: string | undefined }>()

/** The Ollama digest of `model` at `baseUrl` (from `/api/tags`), cached for a minute per server and model. */
export function ollamaEmbeddingModelDigest(baseUrl: string): EmbeddingModelDigestLookup {
  return async (model, signal) => {
    const key = ollamaModelKey(model)
    const cacheKey = `${baseUrl}\n${key}`
    const cached = digestCache.get(cacheKey)
    if (cached && nowMs() - cached.at < digestCacheMs) return cached.digest
    let inventory: Awaited<ReturnType<typeof listOllamaModels>>
    try {
      inventory = await listOllamaModels(baseUrl, signal)
    } catch (error) {
      // A server that cannot list its models is unreachable for embedding too: the pipeline's quiet retry path.
      if (isAbortError(error)) throw error
      throw new ServerConnectionError('Ollama', baseUrl, error)
    }
    const digest = inventory.installed.find((installed) => ollamaModelKey(installed.name) === key)?.digest
    digestCache.set(cacheKey, { at: nowMs(), digest })
    return digest
  }
}

/** Drops the cached digests (tests; a model pull that should be seen at once). */
export function clearEmbeddingModelDigestCache() {
  digestCache.clear()
}

/** `model`'s profile: the catalog's, or for another model one keyed by the digest `lookup` reports. A lookup failure throws. */
export async function resolveEmbeddingModelProfile(model: string, lookup: EmbeddingModelDigestLookup | undefined, signal?: AbortSignal): Promise<EmbeddingModelProfile> {
  if (catalogEmbeddingModel(model) || !lookup) return embeddingModelProfile(model)
  return embeddingModelProfile(model, undefined, await lookup(model, signal))
}
