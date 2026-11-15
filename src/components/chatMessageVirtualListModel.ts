export const defaultChatMessageEstimateRowHeight = 132
export const defaultChatMessageOverscan = 4
const topPaginationThreshold = 200
// When the viewport height isn't measurable yet (initial layout / a transient 0-height pass),
// render at most this many rows at the END instead of ALL of them. Rendering an entire long
// thread at once spikes web-view memory enough to OOM-crash; the thread scrolls to the bottom,
// so the tail is what matters until the real height arrives a frame later.
export const chatUnmeasuredFallbackRows = 30

export function shouldAutoLoadOlderMessages(options: {
  hasOlder: boolean
  loadingOlder: boolean
  requestInFlight: boolean
  scrollTop: number
  previousScrollTop: number
  threshold?: number
}) {
  if (!options.hasOlder || options.loadingOlder || options.requestInFlight) return false
  if (options.scrollTop >= (options.threshold ?? topPaginationThreshold)) return false
  return options.scrollTop <= options.previousScrollTop
}

export function shouldVirtualizeChatMessages(options: { isMobile: boolean; count: number }) {
  void options
  return true
}

export function chatVirtualScrollHeight(options: { totalHeight: number; bottomInset?: number }) {
  const totalHeight = Number.isFinite(options.totalHeight) ? Math.max(0, options.totalHeight) : 0
  const bottomInset = Number.isFinite(options.bottomInset) ? Math.max(0, options.bottomInset ?? 0) : 0
  return totalHeight + bottomInset
}
