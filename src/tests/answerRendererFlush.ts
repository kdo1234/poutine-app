import { flushedEvent, flushRequestEvent } from '../platform/unsavedFlushBridge'

/** A test page answers a vault flush. The app asks; this reports whether the save worked. */
export function answerRendererFlush(ok: boolean) {
  const onRequest = (event: Event) => {
    const detail = (event as CustomEvent<{ requestId?: string }>).detail
    window.dispatchEvent(new CustomEvent(flushedEvent, { detail: { requestId: detail?.requestId, ok } }))
  }
  window.addEventListener(flushRequestEvent, onRequest)
  return () => window.removeEventListener(flushRequestEvent, onRequest)
}
