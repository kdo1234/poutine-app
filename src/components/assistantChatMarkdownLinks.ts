import { objectReferenceIdFromUrl } from '../domain/objectReferenceLinks'
import { safeExternalUrl } from '../domain/safeExternalUrl'

/**
 * What a chat object link shows. A resolved title, including Missing, beats
 * cached link text. A blank lookup (still loading, or an error) keeps the
 * cache, or the id. An open chat's runtime title stays first.
 */
export function chatObjectLinkLabel(id: string, childText: string, resolvedLabel: string | undefined, runtimeChatLabel: string): string {
  const runtime = runtimeChatLabel.trim()
  if (runtime) return runtime
  const resolved = resolvedLabel?.trim() ?? ''
  if (resolved && resolved !== id) return resolved
  const cached = childText.trim()
  if (cached && cached !== id) return cached
  return id
}

/**
 * URL and image policy for assistant chat markdown (model output, so
 * untrusted): the app's one URL allowlist (`safeExternalUrl`: http(s),
 * mailto and the app's own `poutine://object/<id>` references). Anything
 * else (javascript:, data:, file:, vbscript:, relative…) becomes an empty URL.
 */
export function chatMarkdownUrlTransform(url: string): string {
  if (objectReferenceIdFromUrl(url)) return url
  return safeExternalUrl(url) ?? ''
}
