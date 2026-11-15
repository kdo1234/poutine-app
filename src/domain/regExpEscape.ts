/**
 * Text as a literal inside a RegExp source: every syntax character is escaped, so a name, id or
 * typed query built into a pattern matches only itself and cannot add quantifiers or groups.
 * Every pattern built from text at run time escapes it here.
 */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}
