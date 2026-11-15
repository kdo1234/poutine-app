import { applyMarkdownSplices, parseMarkdownChecklistItems, type MarkdownChecklistItem } from './markdownStructure'
import { objectKindForId } from './objectKindConfig'
import { objectReferenceIdFromUrl, objectReferenceUrl, objectReferenceUrlPrefix } from './objectReferenceLinks'
import type { TaskStatus } from './types'
import { pushToMapList } from './mapList'

/**
 * Markdown checkbox ↔ task-object mirroring rules.
 *
 * A note body item like `- [ ] Buy milk` is a plain checkbox. Once promoted it
 * carries a task object link: `- [ ] [Buy milk](poutine://object/task_x)`.
 * An older note may still have an appended `[task](poutine://…)` link; that
 * form is read, not written. The task object is the source of truth:
 * projection rewrites checkbox state from task status, and edits to a linked
 * checkbox produce task status patches.
 *
 * Items come from a real markdown parser (src/domain/markdownStructure.ts) in
 * the order the rich editor renders them, and every rewrite splices only the
 * characters it changes, so bullet markers, formatting and CRLF line endings
 * are kept as the user wrote them.
 */
export type NoteCheckboxItem = {
  /** Zero-based line index of the item in the note body. */
  lineIndex: number
  /** Zero-based index among checkbox items (matches rendered checklist order). */
  checkboxIndex: number
  checked: boolean
  /** Source markdown of the item's text (after the `[x] ` marker). */
  text: string
  /** Plain-text label: formatting and link syntax removed. */
  label: string
  /** Task id from a `poutine://object/task_…` link in the item, if present. */
  taskId?: string
  /** Nesting depth. 0 is a top-level checklist item. */
  depth: number
}

type ParsedCheckbox = NoteCheckboxItem & { source: MarkdownChecklistItem }

function taskLinkOf(item: MarkdownChecklistItem) {
  for (const link of [...item.links].reverse()) {
    if (!link.url.startsWith(objectReferenceUrlPrefix)) continue
    const id = objectReferenceIdFromUrl(link.url)
    if (objectKindForId(id) === 'task') return { ...link, taskId: id }
  }
  return null
}

function parseCheckboxes(body: string): ParsedCheckbox[] {
  return parseMarkdownChecklistItems(body).map((source) => ({
    lineIndex: source.lineIndex,
    checkboxIndex: source.checkboxIndex,
    checked: source.checked,
    text: source.text.trim(),
    label: source.plainText,
    taskId: taskLinkOf(source)?.taskId,
    depth: source.depth,
    source,
  }))
}

export function parseNoteCheckboxItems(body: string): NoteCheckboxItem[] {
  return parseCheckboxes(body).map((item) => ({
    lineIndex: item.lineIndex,
    checkboxIndex: item.checkboxIndex,
    checked: item.checked,
    text: item.text,
    label: item.label,
    taskId: item.taskId,
    depth: item.depth,
  }))
}

export function noteCheckboxItemAt(body: string, checkboxIndex: number): NoteCheckboxItem | undefined {
  return parseNoteCheckboxItems(body).find((item) => item.checkboxIndex === checkboxIndex)
}

/** Checklist items nested under `checkboxIndex`, in document order, stopping at the next sibling. */
export function noteCheckboxSubItems(body: string, checkboxIndex: number): NoteCheckboxItem[] {
  const items = parseNoteCheckboxItems(body)
  const start = items.findIndex((item) => item.checkboxIndex === checkboxIndex)
  const parent = items[start]
  if (!parent) return []
  const children: NoteCheckboxItem[] = []
  for (const item of items.slice(start + 1)) {
    if (item.depth <= parent.depth) break
    children.push(item)
  }
  return children
}

/**
 * Re-locates a checkbox item in a newer body (lines may have been added or removed since it
 * was read): same text and same task link (none, or the dead link it is re-linked from),
 * nearest to its old line.
 */
export function relocateNoteCheckbox(body: string, target: Pick<NoteCheckboxItem, 'lineIndex' | 'text' | 'taskId'>): NoteCheckboxItem | undefined {
  const candidates = parseNoteCheckboxItems(body).filter((item) => item.taskId === target.taskId && item.text === target.text)
  return candidates.sort((left, right) => Math.abs(left.lineIndex - target.lineIndex) - Math.abs(right.lineIndex - target.lineIndex))[0]
}

// Unescaped brackets in plain text become `\[`/`\]` so the text can be link text.
function escapeLinkText(text: string) {
  return text.replace(/\\.|[[\]]/gu, (match) => (match.length === 2 ? match : `\\${match}`))
}

/**
 * Links an unlinked checkbox item to a task by wrapping its text. Brackets are
 * escaped, so an item that already contains a link is wrapped too (no appended
 * `[task](…)`). `options.text` is that link text when the caller has cleaned it.
 * A plain item of a check list gets its `[ ]` marker. Idempotent. `replacing`:
 * the item's dead link (its task was deleted) is dropped first, so Promote
 * re-links it (TIN5). The replacing call keeps `options.text`.
 */
export function linkNoteCheckboxToTask(
  body: string,
  lineIndex: number,
  task: { id: string; name: string },
  options: { replacing?: string; text?: string } = {},
): { body: string; changed: boolean } {
  const item = parseCheckboxes(body).find((candidate) => candidate.lineIndex === lineIndex)
  if (item?.taskId && item.taskId === options.replacing) {
    const relinked = linkNoteCheckboxToTask(unlinkNoteCheckboxTask(body, item.taskId, lineIndex).body, lineIndex, task, { text: options.text })
    return { body: relinked.body, changed: relinked.body !== body }
  }
  if (!item || item.taskId) return { body, changed: false }
  const { source } = item
  const url = objectReferenceUrl(task.id)
  const text = options.text ?? source.text
  const linked = !text.trim()
    ? `[${escapeLinkText(task.name || task.id)}](${url})`
    : `[${escapeLinkText(text)}](${url})`
  const marker = source.marker ? '' : `[${item.checked ? 'x' : ' '}] `
  const next = applyMarkdownSplices(body, [{ start: source.contentStart, end: source.contentEnd, text: `${marker}${linked}` }])
  return { body: next, changed: next !== body }
}

/**
 * Task status a checkbox toggle asks for (null: no change). Unchecking a done
 * task restores the status it had before it was checked when known
 * (`priorStatus`, the task's `statusBeforeCheck`), otherwise `open`.
 */
export function taskStatusForCheckboxState(checked: boolean, currentStatus: TaskStatus | undefined, priorStatus?: TaskStatus): TaskStatus | null {
  if (checked) return currentStatus === 'done' ? null : 'done'
  if (currentStatus !== 'done') return null
  return priorStatus && priorStatus !== 'done' ? priorStatus : 'open'
}

/** `checked`: the state the user flipped a task's lines to; null when lines flipped with no
 *  clear intent (both ways in one edit): the caller re-projects them from the task (S27). */
export type NoteCheckboxToggle = { taskId: string; checked: boolean | null }

/** Each linked task's checkbox states, one per occurrence in document order. */
function linkedCheckboxOccurrences(body: string) {
  const states = new Map<string, boolean[]>()
  for (const item of parseNoteCheckboxItems(body)) {
    if (item.taskId) pushToMapList(states, item.taskId, item.checked)
  }
  return states
}

/**
 * The state the user flipped a task's checkboxes to, or null for no clear intent. With the
 * same number of occurrences, any one that flipped counts (J3-1: the second of two lines
 * linking one task is as much an intent as the first); flips in both directions cancel out.
 * When lines were added or removed, only a flip that every occurrence agrees on counts.
 */
function flippedTo(before: readonly boolean[], after: readonly boolean[]): boolean | null {
  if (before.length === after.length) {
    const flips = new Set(after.filter((checked, index) => checked !== before[index]))
    return flips.size === 1 ? [...flips][0] ?? null : null
  }
  const was = new Set(before)
  const now = new Set(after)
  return was.size === 1 && now.size === 1 && before[0] !== after[0] ? after[0] ?? null : null
}

/** The same lines, some ticked and some unticked in one edit. */
function flippedBothWays(before: readonly boolean[], after: readonly boolean[]) {
  return before.length === after.length && new Set(after.filter((checked, index) => checked !== before[index])).size === 2
}

/**
 * Note → task direction: linked checkboxes the user actually toggled between
 * two versions of the body, in any occurrence. A checkbox that merely disagrees with its
 * task (a stale projection) is not an intent and is not reported, so editing other
 * text never reverts a status changed elsewhere. A link the previous body did not hold
 * is no toggle. Lines of one task ticked and unticked in the same edit are no clear intent:
 * they are reported with `checked: null`. Only the device index's note-body owner calls this (TIN1,
 * src/app/noteCheckboxProjection.ts; ratchet `note-checkbox-toggle-owner`).
 */
export function toggledNoteCheckboxTasks(previousBody: string, nextBody: string): NoteCheckboxToggle[] {
  const previous = linkedCheckboxOccurrences(previousBody)
  const toggles: NoteCheckboxToggle[] = []
  for (const [taskId, after] of linkedCheckboxOccurrences(nextBody)) {
    const before = previous.get(taskId)
    if (!before) continue
    const checked = flippedTo(before, after)
    if (checked !== null || flippedBothWays(before, after)) toggles.push({ taskId, checked })
  }
  return toggles
}

/**
 * Turns the lines linking `taskId` (only line `lineIndex` when given) back into plain
 * checkboxes: a link the item's text became is replaced by its text, an appended
 * `[task](…)` link is dropped. The checked state and every other character stay (TIN5's
 * "Make plain checkbox" for a task that was deleted).
 */
/**
 * Linked checklist lines present in `previousBody` and gone in `nextBody` (the line was
 * removed, not turned back into a plain checkbox with the same text). One id per task.
 */
export function deletedLinkedCheckboxTasks(previousBody: string, nextBody: string): string[] {
  const remaining = parseNoteCheckboxItems(nextBody).map((item) => ({ label: item.label, checked: item.checked, used: false }))
  const gone: string[] = []
  for (const item of parseNoteCheckboxItems(previousBody)) {
    if (!item.taskId) continue
    const match = remaining.find((candidate) => !candidate.used && candidate.label === item.label && candidate.checked === item.checked)
    if (match) {
      match.used = true
      continue
    }
    if (!gone.includes(item.taskId)) gone.push(item.taskId)
  }
  return gone
}

/** The one task id checkbox links gained between the two bodies (a promote). Undefined when it is not exactly one. */
export function addedCheckboxTaskId(previousBody: string, nextBody: string): string | undefined {
  const previous = new Set(parseNoteCheckboxItems(previousBody).flatMap((item) => (item.taskId ? [item.taskId] : [])))
  const added = parseNoteCheckboxItems(nextBody).flatMap((item) => (item.taskId && !previous.has(item.taskId) ? [item.taskId] : []))
  return added.length === 1 ? added[0] : undefined
}

/** Promoted task ids whose checkbox link `previousBody` had and `nextBody` does not (an undo of the promote). */
export function promotedTasksDropped(previousBody: string, nextBody: string, promoted: ReadonlySet<string>): string[] {
  if (promoted.size === 0) return []
  const previous = new Set(parseNoteCheckboxItems(previousBody).flatMap((item) => (item.taskId ? [item.taskId] : [])))
  const next = new Set(parseNoteCheckboxItems(nextBody).flatMap((item) => (item.taskId ? [item.taskId] : [])))
  return [...promoted].filter((taskId) => previous.has(taskId) && !next.has(taskId))
}

export function unlinkNoteCheckboxTask(body: string, taskId: string, lineIndex?: number): { body: string; changed: boolean } {
  const splices = parseCheckboxes(body).flatMap((item) => {
    if (item.taskId !== taskId || (lineIndex !== undefined && item.lineIndex !== lineIndex)) return []
    return item.source.links.flatMap((link) => {
      if (!link.url.startsWith(objectReferenceUrlPrefix) || objectReferenceIdFromUrl(link.url) !== taskId) return []
      const source = body.slice(link.start, link.end)
      const inner = source.slice(1, source.lastIndexOf(']('))
      const appended = link.start > item.source.contentStart && inner === 'task'
      return [appended ? { start: link.start - (body[link.start - 1] === ' ' ? 1 : 0), end: link.end, text: '' } : { start: link.start, end: link.end, text: inner }]
    })
  })
  if (splices.length === 0) return { body, changed: false }
  const next = applyMarkdownSplices(body, splices)
  return { body: next, changed: next !== body }
}

/**
 * Task → note direction (task is source of truth): rewrites checkbox states in
 * the body from current task statuses. Unknown task ids are left untouched.
 * Idempotent by construction.
 */
export function applyTaskStatusesToNoteCheckboxes(
  body: string,
  statusForTaskId: (taskId: string) => TaskStatus | undefined,
): { body: string; changed: boolean } {
  const splices = parseCheckboxes(body).flatMap((item) => {
    if (!item.taskId || !item.source.marker) return []
    const status = statusForTaskId(item.taskId)
    if (status === undefined) return []
    const shouldBeChecked = status === 'done'
    if (shouldBeChecked === item.checked) return []
    return [{ ...item.source.marker, text: shouldBeChecked ? '[x]' : '[ ]' }]
  })
  if (splices.length === 0) return { body, changed: false }
  const next = applyMarkdownSplices(body, splices)
  return { body: next, changed: next !== body }
}

/**
 * The task link whose text is the whole checklist line (the promoted form
 * `- [ ] [Name](poutine://object/task_x)`). An appended `[task](…)` link is not
 * the row's name cache.
 */
function rowCacheLink(item: ParsedCheckbox, body: string) {
  const link = taskLinkOf(item.source)
  if (!link) return null
  const content = body.slice(item.source.contentStart, item.source.contentEnd).trim()
  const raw = body.slice(link.start, link.end)
  if (content !== raw) return null
  return link
}

/**
 * Task → note direction for the name cache: the link text of a row-cache line
 * becomes the task's current name. Other lines are left alone. Idempotent.
 * A missing name (undefined) is not a rename.
 */
export function applyTaskNamesToNoteCheckboxes(
  body: string,
  nameForTaskId: (taskId: string) => string | undefined,
): { body: string; changed: boolean } {
  const splices = parseCheckboxes(body).flatMap((item) => {
    const link = rowCacheLink(item, body)
    if (!link) return []
    const name = nameForTaskId(link.taskId)
    if (name === undefined || name === link.text) return []
    return [{ start: link.start, end: link.end, text: `[${escapeLinkText(name)}](${objectReferenceUrl(link.taskId)})` }]
  })
  if (splices.length === 0) return { body, changed: false }
  const next = applyMarkdownSplices(body, splices)
  return { body: next, changed: next !== body }
}

/** The name a row-cache line's text changed to, or null when the lines do not agree. */
function renamedTo(before: readonly string[], after: readonly string[]): string | null {
  if (before.length === after.length) {
    const changes = new Set(after.filter((text, index) => text !== before[index]))
    return changes.size === 1 ? [...changes][0] ?? null : null
  }
  const was = new Set(before)
  const now = new Set(after)
  return was.size === 1 && now.size === 1 && before[0] !== after[0] ? after[0] ?? null : null
}

function rowCacheNames(body: string) {
  const names = new Map<string, string[]>()
  for (const item of parseCheckboxes(body)) {
    const link = rowCacheLink(item, body)
    if (link) pushToMapList(names, link.taskId, link.text)
  }
  return names
}

/**
 * Note → task direction for the name: row-cache lines whose link text changed
 * between two bodies. A line that was not linked before is not a rename. Lines
 * of one task renamed to different texts in one edit are no clear intent.
 * Only the device index's note-body owner calls this (TIN7,
 * src/app/noteCheckboxProjection.ts).
 */
export function renamedNoteCheckboxTasks(previousBody: string, nextBody: string): Array<{ taskId: string; name: string }> {
  const previous = rowCacheNames(previousBody)
  const renamed: Array<{ taskId: string; name: string }> = []
  for (const [taskId, after] of rowCacheNames(nextBody)) {
    const before = previous.get(taskId)
    if (!before) continue
    const name = renamedTo(before, after)?.trim()
    if (name) renamed.push({ taskId, name })
  }
  return renamed
}
