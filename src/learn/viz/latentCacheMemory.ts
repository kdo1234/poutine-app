/**
 * Pure TS memory math for the `latent-cache` bespoke viz. No React/DOM
 * imports.
 *
 * Per token, a standard KV cache stores a full key and value vector for
 * every attention head; multi-head latent attention (MLA) stores one small
 * shared "latent" vector instead, expanded back out only when needed. Both
 * totals grow linearly with sequence length, but the latent one grows much
 * slower.
 */

/** Illustrative bytes per stored number (fp32) — the totals are for comparing the two schemes, not byte-exact to any real model. */
const BYTES_PER_NUMBER = 4

export interface CacheMemory {
  fullBytesPerToken: number
  latentBytesPerToken: number
  fullTotalBytes: number
  latentTotalBytes: number
}

/** Memory used by a full KV cache vs. a latent cache after `seqLen` tokens. */
export function cacheMemory(seqLen: number, nHead: number, headDim: number, latentDim: number): CacheMemory {
  const fullBytesPerToken = 2 * nHead * headDim * BYTES_PER_NUMBER // one key + one value vector, per head
  const latentBytesPerToken = latentDim * BYTES_PER_NUMBER
  return {
    fullBytesPerToken,
    latentBytesPerToken,
    fullTotalBytes: fullBytesPerToken * seqLen,
    latentTotalBytes: latentBytesPerToken * seqLen,
  }
}
