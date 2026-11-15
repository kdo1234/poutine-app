/**
 * Shared request/event plumbing for providers whose process runs in the
 * Electron main process and streams stdout lines back over the platform
 * bridge (Claude Code CLI, sandboxed Python agent).
 *
 * Yields each stdout line and returns the exit event. The child is aborted
 * when the signal fires AND whenever the consumer stops early (return/throw
 * before the exit event) — a caller that stops reading must never leave the
 * process running.
 */

type AgentStreamEvent =
  | { requestId: string; kind: 'line'; line: string }
  | { requestId: string; kind: 'exit'; code: number | null; error?: string }

export type AgentExitEvent = Extract<AgentStreamEvent, { kind: 'exit' }>

export type AgentEventStreamOptions = {
  requestId: string
  subscribe: (listener: (event: AgentStreamEvent) => void) => () => void
  start: () => Promise<{ ok: true } | { ok: false; reason: string }>
  abort: () => void
  abortError: () => Error
  signal?: AbortSignal
}

type QueueItem = AgentStreamEvent | { kind: 'abort' }

function createEventQueue() {
  const items: QueueItem[] = []
  let wake: (() => void) | null = null
  return {
    push(item: QueueItem) {
      items.push(item)
      wake?.()
      wake = null
    },
    async next(): Promise<QueueItem> {
      while (items.length === 0) {
        await new Promise<void>((resolve) => { wake = resolve })
      }
      return items.shift() as QueueItem
    },
  }
}

export async function* streamAgentEvents(options: AgentEventStreamOptions): AsyncGenerator<string, AgentExitEvent, void> {
  const { requestId, signal } = options
  if (signal?.aborted) throw options.abortError()
  const queue = createEventQueue()
  const unsubscribe = options.subscribe((event) => {
    if (event.requestId === requestId) queue.push(event)
  })
  let finished = false
  const onAbort = () => {
    options.abort()
    queue.push({ kind: 'abort' })
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const startResult = await options.start()
    if (!startResult.ok) {
      finished = true
      throw new Error(startResult.reason)
    }
    while (true) {
      const event = await queue.next()
      if (event.kind === 'abort') {
        finished = true
        throw options.abortError()
      }
      if (event.kind === 'exit') {
        finished = true
        return event
      }
      yield event.line
    }
  } finally {
    if (!finished) options.abort()
    unsubscribe()
    signal?.removeEventListener('abort', onAbort)
  }
}
