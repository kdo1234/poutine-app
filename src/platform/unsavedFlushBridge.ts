/**
 * Main's flush requests cross from preload to the page as window events (electron/preload.ts).
 * The page's listener (src/app/useAppShellSideEffects.ts) cancels each request event to say it
 * took it; the answer comes back as `flushedEvent`.
 */
import { dispatchTypedEvent } from './dispatchTypedEvent'

export const flushRequestEvent = 'poutineFlushUnsavedData'
export const flushedEvent = 'poutineUnsavedDataFlushed'
/** Main cancelled a quit (Keep Open): the page releases its quit lock. */
export const quitCancelledEvent = 'poutineQuitCancelled'
/** The page sends this once its flush listener is in place. */
export const flushListenerReadyEvent = 'poutineFlushListenerReady'

/** Main's quit flush (electron/main.ts, the shutdown's `renderer-flush` step) sends this reason. */
export const quitFlushReason = 'before-quit'

/** Main's flush before it closes one window (a second window, or the last one hidden). */
const windowCloseFlushReason = 'window-close'

/** The flushes whose answer main asks the person about when a draft cannot be saved (A5): a quit and a window close. */
export function reportsUnsavableForFlushReason(reason: string): boolean {
  return reason === quitFlushReason || reason === windowCloseFlushReason
}

type FlushRequest = { requestId: string; reason: string }

/**
 * Preload's half of the bridge. A request the page did not take (it is still loading, so its
 * listener is not there yet) gets `false` after `timeoutMs`; one it took gets no timeout answer. A quit request it did not take is
 * kept and sent again once the page says its listener is ready, so a window still loading
 * when the quit starts locks its editors too (QUIT-INPUT, STORE-4). `quitStarted` covers a
 * document that began after main's request went out (a reload during the quit): preload asks
 * main at startup. Main may have stopped waiting by then; the page still refuses edits,
 * because nothing would save them.
 */
export function installUnsavedFlushBridge(options: {
  target: EventTarget
  complete: (requestId: string, ok: boolean) => void
  timeoutMs: number
  setTimer?: (run: () => void, ms: number) => () => void
}): { request: (requestId: string, reason?: string) => void; quitStarted: () => void; quitCancelled: () => void; askQuitStarted: (ask: () => Promise<boolean>) => Promise<void> } {
  const { target, complete, timeoutMs } = options
  const setTimer = options.setTimer ?? ((run, ms) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  })
  let undeliveredQuit: FlushRequest | null = null
  let pageReady = false
  /** Sends the request event; true when the page took it (cancelled it). */
  const deliver = (request: FlushRequest): boolean => !dispatchTypedEvent(flushRequestEvent, target, { cancelable: true, detail: request })

  const send = (request: FlushRequest) => {
    let answered = false
    const answer = (ok: boolean) => {
      if (answered) return
      answered = true
      cancelTimer()
      target.removeEventListener(flushedEvent, onFlushed)
      complete(request.requestId, ok)
    }
    // A request the page took and is still saving gets no answer here: main's own deadline ends the wait and reports it as
    // timed out. Answering false at the same moment raced main's timer and read as a refusal, which asks and holds a quit open.
    let taken = false
    const cancelTimer = setTimer(() => { if (!taken) answer(false) }, timeoutMs)
    function onFlushed(event: Event) {
      const detail = (event as CustomEvent<{ requestId?: string; ok?: boolean }>).detail
      if (detail?.requestId === request.requestId) answer(detail.ok === true)
    }
    target.addEventListener(flushedEvent, onFlushed)
    taken = deliver(request)
    if (!taken && request.reason === quitFlushReason) undeliveredQuit = request
  }

  target.addEventListener(flushListenerReadyEvent, () => {
    pageReady = true
    const request = undeliveredQuit
    undeliveredQuit = null
    // A request main still waits for is answered through its own send's listener.
    if (request) deliver(request)
  })

  const quitStarted = () => {
    // Main answers nothing for this one: its own request went to the document before this one.
    const request = { requestId: 'quit-started', reason: quitFlushReason }
    if (pageReady) deliver(request)
    else undeliveredQuit ??= request
  }

  const quitCancelled = () => {
    undeliveredQuit = null
    dispatchTypedEvent(quitCancelledEvent, target, {})
  }

  return {
    request: (requestId, reason) => { send({ requestId, reason: reason ?? 'main-process-request' }) },
    quitStarted,
    quitCancelled,
    /** Asks main at startup whether a quit began; a failed ask leaves this page unlocked (main's own request still reaches a page loaded before the quit). */
    askQuitStarted: async (ask) => {
      // best-effort: a failed ask leaves this page unlocked; main's own request still reaches a page loaded before the quit
      if (await ask().catch(() => false)) quitStarted()
    },
  }
}
