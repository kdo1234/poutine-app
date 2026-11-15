import { cancelFrame, requestFrame } from '../platform/animationFrame'

/**
 * The queued-prompt auto-send's one pending start (AssistantChat's dequeue effect): `pending`
 * is true from the moment a send is scheduled until it runs, so a re-render can't schedule a
 * second one. The returned cleanup cancels a send that has not started yet and clears
 * `pending` with it; otherwise a dependency change between scheduling and the frame firing
 * left `pending` set with no send coming, and the queue never sent again.
 */
export function scheduleQueuedPromptAutoSend(pending: { current: boolean }, send: () => void): () => void {
  pending.current = true
  let started = false
  const frame = requestFrame(() => {
    started = true
    send()
  })
  return () => {
    cancelFrame(frame)
    if (!started) pending.current = false
  }
}
