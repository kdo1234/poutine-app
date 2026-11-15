import type { MacNoteExportKind } from '../domain/noteExportFile'

export type { MacNoteExportKind } from '../domain/noteExportFile'

/** Mac note-menu export (NF13). Absent where the desktop bridge is absent. */
export const macNoteExportActions = [
  { id: 'note-share', label: 'Share', systemImage: 'square.and.arrow.up' },
  { id: 'note-print', label: 'Print', systemImage: 'printer' },
  { id: 'note-save-pdf', label: 'Save as PDF', systemImage: 'doc.richtext' },
  { id: 'note-export-markdown', label: 'Export as Markdown', systemImage: 'doc.plaintext' },
] as const

export type MacNoteExportActionId = (typeof macNoteExportActions)[number]['id']

type NoteExportCall = {
  action: MacNoteExportKind
  text: string
  fileName: string
}

export type NoteExportBridge = {
  /** Rejects on a failure (R14); a cancel is the one outcome. */
  exportNote: (request: NoteExportCall) => Promise<{ ok: true } | { ok: false; reason: 'cancelled' }>
}

export function macNoteExportKind(id: MacNoteExportActionId): MacNoteExportKind {
  if (id === 'note-print') return 'print'
  if (id === 'note-save-pdf') return 'pdf'
  if (id === 'note-export-markdown') return 'markdown'
  return 'share'
}

/** The desktop bridge, or null on iPhone, iPad, and tests that do not install it. */
export function macNoteExportApi(): NoteExportBridge | null {
  if (typeof window === 'undefined') return null
  const exportNote = window.poutine?.exportNote
  return typeof exportNote === 'function' ? { exportNote } : null
}

/**
 * The rendered note. The rich body wins; a plain or source note uses the text
 * that is actually mounted.
 */
export function notePrintElement(container: ParentNode | null): HTMLElement | null {
  if (!container) return null
  return container.querySelector<HTMLElement>('.markdown-body-content')
    ?? container.querySelector<HTMLElement>('textarea.markdown-editor-fallback')
    ?? container.querySelector<HTMLElement>('.cm-content')
}

/** Marks the note and each ancestor so print CSS can hide the rest of the app. */
function markNotePrintTarget(target: HTMLElement): () => void {
  const touched: { element: HTMLElement; previous: string | null }[] = []
  const mark = (element: HTMLElement, value: string) => {
    touched.push({ element, previous: element.getAttribute('data-note-printing') })
    element.setAttribute('data-note-printing', value)
  }
  mark(target, 'note')
  let parent = target.parentElement
  while (parent) {
    mark(parent, '')
    parent = parent.parentElement
  }
  return () => {
    for (const entry of touched) {
      if (entry.previous === null) entry.element.removeAttribute('data-note-printing')
      else entry.element.setAttribute('data-note-printing', entry.previous)
    }
  }
}

/** Asks main to export. Print and PDF stay marked until main has snapshotted the page. */
export async function runMacNoteExport(args: {
  action: MacNoteExportKind
  text: string
  fileName: string
  exportNote: NoteExportBridge['exportNote']
  renderedNote: HTMLElement | null
  onFailed: () => void
}) {
  const prints = args.action === 'print' || args.action === 'pdf'
  if (prints && !args.renderedNote) {
    args.onFailed()
    return
  }
  const unmark = prints && args.renderedNote ? markNotePrintTarget(args.renderedNote) : null
  try {
    // A cancel resolves and is not reported; a failure rejects (R14).
    await args.exportNote({ action: args.action, text: args.text, fileName: args.fileName })
  } catch {
    args.onFailed()
  } finally {
    unmark?.()
  }
}
