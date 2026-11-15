/**
 * The only production read of `process.platform` and `navigator.platform` (APP-3, PORT-1).
 * Callers keep their existing branches, including win32. This module adds no Windows feature.
 */

/** Node's host platform. The one production read of `process.platform`. */
export function hostPlatform(): NodeJS.Platform {
  return process.platform
}

/** The browser platform string. Empty when this process has no navigator (main, scripts). */
export function navigatorPlatform(): string {
  if (typeof navigator === 'undefined') return ''
  return navigator.platform ?? ''
}
