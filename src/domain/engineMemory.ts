import { engineMemoryMarginBytes, engineOverheadBytes } from './limits'

export type EngineAvailabilityState =
  /** Assets present; `prepare()` only loads. */
  | 'ready'
  /** Needs a download (user- or OS-managed) before use. */
  | 'needsDownload'
  /** A download started by `prepare()` is in progress. */
  | 'downloading'
  /** The host can never run this engine (hardware, OS version, Apple Intelligence off, …). */
  | 'unsupported'
  /** Temporarily unavailable (service not running, permission denied, low memory, …). */
  | 'unavailable'

export type EngineAvailability = {
  state: EngineAvailabilityState
  /** Download size when `needsDownload`, size on disk otherwise. */
  sizeBytes?: number
  /** BCP-47 locales the engine can serve (speech) or is tuned for (LLM). */
  languages?: string[]
  /**
   * Assets are owned by the OS (SpeechAnalyzer locales, Apple Foundation
   * Models). The model screen shows "managed by system" and asks for consent
   * before `prepare()` triggers the OS download.
   */
  managedBySystem?: boolean
  /** Human-readable reason for `unsupported` / `unavailable`. */
  reason?: string
}

export type EngineMemoryEstimate = {
  weightsBytes: number
  kvCacheBytes: number
  overheadBytes: number
  totalBytes: number
}

export function estimateLlmMemory(input: {
  weightsBytes: number
  kvBytesPerToken: number
  contextTokens: number
  overheadBytes?: number
}): EngineMemoryEstimate {
  const weightsBytes = Math.max(0, input.weightsBytes)
  const kvCacheBytes = Math.max(0, input.kvBytesPerToken) * Math.max(0, input.contextTokens)
  const overheadBytes = input.overheadBytes ?? engineOverheadBytes
  return { weightsBytes, kvCacheBytes, overheadBytes, totalBytes: weightsBytes + kvCacheBytes + overheadBytes }
}

/** `available ≥ weights + KV(ctx) + overhead + margin` (report §5.5). */
export function memoryFits(
  estimate: EngineMemoryEstimate,
  availableBytes: number,
  options: { marginBytes?: number } = {},
): boolean {
  const margin = options.marginBytes ?? engineMemoryMarginBytes
  return availableBytes >= estimate.totalBytes + margin
}
