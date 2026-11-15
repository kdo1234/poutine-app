/**
 * The task live table inserted into a note (KIND-2). The task descriptor declares
 * this module under `[handWritten] modules`.
 */
import { poutineViewTaskTemplateMarkdown, type PoutineViewKind } from './poutineViewBlock'

/** The task live-table template, or null when `kind` is not a task. */
export function taskLiveTableMarkdown(kind: PoutineViewKind): string | null {
  if (kind !== 'task') return null
  return poutineViewTaskTemplateMarkdown()
}
