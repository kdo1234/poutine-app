const linuxNoteExportActions = new Set(['print', 'pdf', 'markdown'])

/** Print, PDF and Markdown. The share action stays off. */
export function linuxNoteExportAllowed(action: string): boolean {
  return linuxNoteExportActions.has(action)
}
