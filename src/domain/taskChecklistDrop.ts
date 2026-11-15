/**
 * A task dropped on a checklist (TIN12, KIND-2). The task descriptor declares this
 * module under `[handWritten] modules`. It imports nothing: objectReferenceLinks is
 * inlined into the device index, and a side-effect import there would pull this in.
 */
export function taskChecklistDropMarkdown(kind: string, link: string, onChecklist: boolean): string | null {
  if (kind !== 'task' || !onChecklist) return null
  return `\n\n- [ ] ${link}\n\n`
}
