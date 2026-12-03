import limits from '../../shared/contracts/limits.json' with { type: 'json' }

/**
 * The shared byte and length limits (N9), from shared/contracts/limits.json: the one place a
 * limit's value lives, so main, the renderer and the helpers cannot drift apart.
 */

/** The largest message body a relay sends or accepts where no larger limit is named (1 MiB). */
export const bodyMaxBytes: number = limits.bodyMaxBytes

/** The merge engine's cap on a text it will diff, in UTF-8 bytes. Not the HTTP or relay body cap. */
export const maxMergeTextBytes: number = limits.maxMergeTextBytes

/** How many characters of an error's stack a diagnostic record keeps. */
export const diagnosticStackMaxChars: number = limits.diagnosticStackMaxChars

/**
 * The one per-file cap (D2): 50 MB (decimal, as the app displays sizes), below the 64 MiB one sync
 * bundle carries (SyncBundleLimits, SY5), so a single file is refused at intake, never mid-sync.
 * The iOS capture outbox's twin is CaptureOutbox.maxSourceBytes.
 */
export const maxSourceBytes: number = limits.maxSourceBytes

/** Runtime and allocator overhead an on-device engine adds on top of weights and KV cache (256 MiB). */
export const engineOverheadBytes: number = limits.engineOverheadBytes

/** Headroom kept free for the rest of the app and the OS when checking that a model fits (512 MiB). */
export const engineMemoryMarginBytes: number = limits.engineMemoryMarginBytes

/** The provider HTTP response cap (8 MiB). Not bodyMaxBytes. */
export const providerResponseMaxBytes: number = limits.providerResponseMaxBytes

/** The remote-image body cap (20 MB). Not bodyMaxBytes. */
export const remoteImageMaxBytes: number = limits.remoteImageMaxBytes

/** The largest vault object file that is read (16 MB). Not bodyMaxBytes and not maxMergeTextBytes. */
export const maxVaultObjectBytes: number = limits.maxVaultObjectBytes

/** `stack` cut to what a diagnostic record keeps, or undefined when there is none. */
export function diagnosticStack(stack: string | null | undefined): string | undefined {
  return stack?.slice(0, diagnosticStackMaxChars) ?? undefined
}

/** Bytes in one MiB, for limits written in MiB. */
export const bytesPerMebibyte = 1024 * 1024
