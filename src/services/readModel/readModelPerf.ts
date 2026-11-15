/** Slow read-model perf notes. The desktop reader posts them; iOS leaves the note unset (no main.log). */

export const slowReadModelPerfMs = 250

export type ReadModelPerfEvent = 'perf.search' | 'perf.list_query'

export type ReadModelPerfNote = (event: ReadModelPerfEvent, durationMs: number, count: number) => void

type PerfNoteMessage = { type: 'perf'; event: ReadModelPerfEvent; durationMs: number; count: number }

let note: ReadModelPerfNote | null = null

export function setReadModelPerfNote(next: ReadModelPerfNote | null): void {
  note = next
}

export function noteReadModelPerf(event: ReadModelPerfEvent, durationMs: number, count: number): void {
  if (!(durationMs > slowReadModelPerfMs)) return
  note?.(event, durationMs, count)
}

export function isReadModelPerfNote(message: unknown): message is PerfNoteMessage {
  if (typeof message !== 'object' || message === null) return false
  const value = message as Partial<PerfNoteMessage>
  return value.type === 'perf'
    && (value.event === 'perf.search' || value.event === 'perf.list_query')
    && typeof value.durationMs === 'number'
    && Number.isFinite(value.durationMs)
    && typeof value.count === 'number'
    && Number.isFinite(value.count)
}
