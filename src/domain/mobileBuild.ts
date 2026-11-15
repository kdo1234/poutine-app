/** The mobile bundle. `vite.mobile.config.ts` sets `__PLATFORM__`; desktop builds leave it unset. */
export function isMobileBuild(): boolean {
  return typeof __PLATFORM__ !== 'undefined' && __PLATFORM__ === 'mobile'
}

/** Desktop builds talk to MLX through the host bridge. A mobile build runs MLX in the WebView. */
export function shouldUseDesktopMlxBridge(): boolean {
  return !isMobileBuild()
}
