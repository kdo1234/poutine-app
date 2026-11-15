/**
 * Anthropic prompt-cache tokens on a usage object. `input_tokens` leaves both
 * cache buckets out, so a count of input alone misses writes (`cache_creation_input_tokens`)
 * the same way it used to miss reads. Absent or non-finite fields count as zero.
 */
export function anthropicCacheTokens(usage: {
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
} | undefined): number {
  if (!usage) return 0
  return finiteCount(usage.cache_read_input_tokens) + finiteCount(usage.cache_creation_input_tokens)
}

/** True when the usage object reported either cache bucket, including an explicit zero. */
export function anthropicUsageReportsCache(usage: {
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
} | undefined): boolean {
  if (!usage) return false
  return typeof usage.cache_read_input_tokens === 'number' || typeof usage.cache_creation_input_tokens === 'number'
}

function finiteCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
