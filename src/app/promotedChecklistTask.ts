import { localDateKey, nowDate } from '../domain/dateKeys'
import { createTask } from '../domain/markdown'
import { parseQuickAdd, withoutResolvedMentions } from '../domain/quickAddTokens'
import type { TaskRecord } from '../domain/types'
import { taskStatusDraftPatch } from './appHelpers'
import type { PersonReferenceResolution } from './personDirectory'

/**
 * One checklist line turned into a task (TIN8). The quick-add parser supplies the
 * date, urgency, @mentions and #tags (into the task's tags field).
 */
export type ChecklistTaskCreateRequest = {
  /** Source markdown of the item, after the checkbox marker. */
  text: string
  /** Plain label: formatting and link syntax removed. */
  label: string
  checked: boolean
  /**
   * The line is a dead task link being replaced. Its raw markdown is the old
   * link, so the new link text is the cleaned plain label, not that link.
   */
  deadLink?: boolean
  projectId?: string
  parentTaskId?: string
  today?: Date
}

export type PromotedChecklistTask = {
  task: TaskRecord
  /** Cleaned raw markdown, or the cleaned plain label when `deadLink`. */
  linkText: string
}

function onDay(today: Date | undefined): Date {
  return today ?? nowDate()
}

function uniqueMentions(names: readonly string[]): string[] {
  const unique: string[] = []
  for (const name of names) {
    if (!unique.includes(name)) unique.push(name)
  }
  return unique
}

function parsedTitles(request: Pick<ChecklistTaskCreateRequest, 'text' | 'label' | 'deadLink'>, today: Date) {
  // A task has a tags field: `#tag` moves out of the line into it.
  const linkParsed = parseQuickAdd(request.deadLink ? request.label : request.text, { today, cutTags: true })
  const nameParsed = parseQuickAdd(request.label, { today, cutTags: true })
  return {
    linkParsed,
    nameParsed,
    mentions: uniqueMentions([...linkParsed.mentions, ...nameParsed.mentions]),
  }
}

/** @mentions the checklist owner resolves, in first-seen order. */
export function promotedChecklistMentions(
  request: Pick<ChecklistTaskCreateRequest, 'text' | 'label' | 'deadLink' | 'today'>,
): string[] {
  return parsedTitles(request, onDay(request.today)).mentions
}

/** A person id to store, or null when the mention stays in the title. */
function resolvedPersonId(person: PersonReferenceResolution | undefined): string | null {
  if (!person?.id || person.ambiguousIds?.length) return null
  return person.id
}

/**
 * The task a checklist line promotes to. `people` lines up with
 * `promotedChecklistMentions` for the same request. An empty id or
 * `ambiguousIds` leaves that @mention in the title (no first-match guess).
 */
export function createPromotedChecklistTask(
  request: ChecklistTaskCreateRequest & {
    people: readonly PersonReferenceResolution[]
    currentUserId?: string
  },
): PromotedChecklistTask {
  const today = onDay(request.today)
  const { linkParsed, nameParsed, mentions } = parsedTitles(request, today)
  const resolvedNames: string[] = []
  const assignees: string[] = []
  for (let index = 0; index < mentions.length; index += 1) {
    const name = mentions[index]
    const id = resolvedPersonId(request.people[index])
    if (!name || !id) continue
    resolvedNames.push(name)
    if (!assignees.includes(id)) assignees.push(id)
  }
  const name = withoutResolvedMentions(nameParsed.title, resolvedNames)
  const linkText = withoutResolvedMentions(linkParsed.title, resolvedNames)
  const patch = taskStatusDraftPatch(
    request.checked ? 'done' : 'new',
    localDateKey(today),
    { assignees },
    request.currentUserId ?? '',
  )
  const task = createTask(name, {
    projectId: request.projectId,
    parentTaskId: request.parentTaskId,
    status: patch.status,
    completedAt: patch.completedAt || undefined,
    assignees: patch.assignees ? [...patch.assignees] : assignees,
    dueDate: nameParsed.dueDate ?? linkParsed.dueDate,
    urgent: nameParsed.urgent || linkParsed.urgent,
    tags: [...nameParsed.tags, ...linkParsed.tags],
  })
  return { task, linkText }
}
