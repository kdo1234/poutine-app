/** Mac note-menu export. Main and the note menu share these names. */
export type MacNoteExportKind = 'share' | 'print' | 'pdf' | 'markdown'

/** A save-dialog file name. Slashes become spaces, so a title cannot be a path. */

function withoutControls(name: string): string {
  let out = ''
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 32) out += char
  }
  return out
}

export function noteExportBaseName(name: string): string {
  const cleaned = withoutControls(name)
    .replace(/[/\\]/gu, ' ')
    .replace(/[:"*?<>|]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 80)
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'Note'
  return cleaned
}

/** `name` plus `.md` or `.pdf`. An existing extension of either kind is not doubled. */
export function noteExportFileName(name: string, extension: 'md' | 'pdf'): string {
  const stem = noteExportBaseName(name).replace(/\.(?:md|markdown|pdf)$/iu, '')
  return `${stem || 'Note'}.${extension}`
}
