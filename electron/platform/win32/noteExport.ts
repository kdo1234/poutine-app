const windowsNoteExportActions = new Set(['print', 'pdf', 'markdown'])

/** Print, PDF and Markdown. The share action stays off. */
export function windowsNoteExportAllowed(action: string): boolean {
  return windowsNoteExportActions.has(action)
}
