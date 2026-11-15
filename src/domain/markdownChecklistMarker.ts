/**
 * The one checklist-marker parser: a bullet (or ordered) marker, then the task-list checkbox
 * `[ ]`/`[x]`/`[X]`, then its spacing. The note editor's checklist structure
 * (markdownStructure.ts) locates a task item's checkbox with it, and every line importer
 * (Quick Entry's task lists, inboxImport.ts) strips the marker with it, so a pasted
 * `- [x] Call the bank` is a done task named "Call the bank", never one named "[x] Call the bank".
 * Kept free of the markdown parser so light importers can use it.
 */
export const taskItemPrefixPattern = /^(?:[-*+]|\d{1,9}[.)])[ \t]+(\[[ xX]\])[ \t]*/u

/** A single line's checklist marker and the text after it, or null when the line is not a checklist item. */
export function checklistLineMarker(line: string): { checked: boolean; text: string } | null {
  const prefix = taskItemPrefixPattern.exec(line.trimStart())
  if (!prefix) return null
  return { checked: prefix[1] !== '[ ]', text: line.trimStart().slice(prefix[0].length).trim() }
}
