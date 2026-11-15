/**
 * The line for the note open that is about to run. The generated opener cannot
 * take an argument, so the open owner reads this in the same turn and puts it
 * on that note panel. It is not a store the note panel watches.
 */
let noteOpenLine: { id: string; lineIndex: number } | undefined

export function passNoteOpenLine(id: string, lineIndex: number) {
  noteOpenLine = { id, lineIndex }
}

export function consumeNoteOpenLine(id: string): number | undefined {
  if (!noteOpenLine) return undefined
  const line = noteOpenLine.id === id ? noteOpenLine.lineIndex : undefined
  noteOpenLine = undefined
  return line
}

export function notePanelHighlightLine(panel: object): number | undefined {
  if (!('highlightLine' in panel)) return undefined
  const line = panel.highlightLine
  return typeof line === 'number' && Number.isInteger(line) && line >= 0 ? line : undefined
}

/** Puts the Show-in-note line on a panel an open reuses, or clears it. The same object comes back when nothing changes. */
export function panelWithOpenHighlight<T extends object>(existing: T, incoming: object): T {
  const incomingLine = notePanelHighlightLine(incoming)
  if (!('highlightLine' in existing)) {
    if (incomingLine === undefined) return existing
    return { ...existing, highlightLine: incomingLine }
  }
  if (existing.highlightLine === incomingLine) return existing
  if (incomingLine === undefined) {
    const { highlightLine: _line, ...rest } = existing
    return rest as T
  }
  return { ...existing, highlightLine: incomingLine }
}

/** A rich-text note can mark one body line. A plain-text note or the source view does not. */
export function noteBodyLineHighlight(input: {
  lineIndex: number | undefined
  plainText: boolean
  source: boolean
}): number | undefined {
  if (input.plainText || input.source) return undefined
  if (input.lineIndex === undefined || !Number.isInteger(input.lineIndex) || input.lineIndex < 0) return undefined
  return input.lineIndex
}
