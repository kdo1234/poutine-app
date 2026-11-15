/**
 * Learn activity events: surfaces and orchestrators report what happened (an answer, a solved
 * exercise, a finished page); `LearnActivityRecorder` is the only listener and persists the day's
 * counts. Decoupled so answering never waits on a vault write.
 */
import type { DayCounts } from './activityLog'

type Listener = (delta: Partial<DayCounts>) => void
const listeners = new Set<Listener>()

export function emitLearnActivity(delta: Partial<DayCounts>): void {
  for (const listener of listeners) listener(delta)
}

export function subscribeLearnActivity(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
