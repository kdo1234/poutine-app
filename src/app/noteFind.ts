import { createChangeSignal } from '../domain/externalStore'
/**
 * In-editor find for a note panel (NF9). The find bar sets the query as the user types.
 * Next and previous call `go`. The note editor registers the controller for its panel id.
 */

export type NoteFindSnapshot = {
  query: string
  index: number
  count: number
}

export type NoteFindController = {
  setQuery: (query: string) => void
  go: (backwards: boolean) => void
  replace: (replacement: string) => void
  replaceAll: (replacement: string) => void
  snapshot: () => NoteFindSnapshot
}

const emptySnapshot: NoteFindSnapshot = { query: '', index: 0, count: 0 }

const controllers = new Map<string, NoteFindController>()
const changes = createChangeSignal()

function emitNoteFind() {
  changes.notify()
}

export function subscribeNoteFind(listener: () => void): () => void {
  return changes.subscribe(listener)
}

export function registerNoteFindController(panelId: string, controller: NoteFindController): () => void {
  controllers.set(panelId, controller)
  emitNoteFind()
  return () => {
    if (controllers.get(panelId) === controller) controllers.delete(panelId)
    emitNoteFind()
  }
}

export function noteFindFor(panelId: string): NoteFindController | undefined {
  return controllers.get(panelId)
}

export function noteFindSnapshot(panelId: string): NoteFindSnapshot {
  return controllers.get(panelId)?.snapshot() ?? emptySnapshot
}

/** Case-insensitive, non-overlapping matches of `query` inside one text node. */
export function noteTextMatchRanges(text: string, query: string): Array<{ start: number; end: number }> {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const hay = text.toLowerCase()
  const ranges: Array<{ start: number; end: number }> = []
  let from = 0
  while (from < hay.length) {
    const at = hay.indexOf(needle, from)
    if (at < 0) break
    ranges.push({ start: at, end: at + needle.length })
    from = at + needle.length
  }
  return ranges
}
