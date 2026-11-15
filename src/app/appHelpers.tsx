import { personNameFromParts } from '../domain/personName'
import { taskToEditorDraft } from '../domain/objectEditorState'
import { Fragment, type ReactNode } from 'react'
import type { ThreadMessage } from '@assistant-ui/react'
import { parseSlashCommand } from '../domain/commands'
import type { ChatAttachment, ChatMessage, NoteRecord, PersonRecord, TaskRecord } from '../domain/types'
import { formatLocalDate } from '../domain/dateDisplay'
import { enumOptionLabel } from '../domain/enumLabels'
import { applyObjectSaveTransforms } from '../domain/ruleAdapters'
import { generatedSidebarItems } from '../domain/poutineRules'
import { objectKindDisplayNameForNewAction } from '../domain/objectKindConfig'
import { joinMeta, localDateKey } from './uiText'
import { markdownLinkSpans, objectReferenceIdFromUrl } from '../domain/objectReferenceLinks'
import { objectSchemas, type ObjectFieldSchema } from '../domain/objectSchemas'
import type { WorkspaceSection } from './types'
import type { TaskEditorDraft } from '../domain/objectEditorState'
import { chatAttachmentRefOf, sourceChipOf } from '../services/chatAttachmentRef'
import { recordWithDefaults } from '../domain/newRecord'
import { restAfterSpace, taggedBlocks } from '../domain/lineScan'
import { nowDate } from '../domain/dateKeys'

export { personNameFromParts, taskToEditorDraft }

export { enumOptionLabel }

export function sidebarCreateLabel(section: WorkspaceSection) {
  const item = generatedSidebarItems.find((candidate): candidate is Extract<typeof generatedSidebarItems[number], { kind: 'objectList' }> => candidate.kind === 'objectList' && candidate.section === section)
  const label = item?.section === 'pages'
    ? item.label.toLowerCase()
    : item && 'newActionId' in item && item.newActionId
    ? objectKindDisplayNameForNewAction(item.newActionId).toLowerCase()
    : item?.label.toLowerCase() ?? section
  return `Create ${label} from sidebar`
}

export function calendarTaskPreview(task: TaskRecord, projectLabel = task.projectId, assigneeLabels = task.assignees) {
  return taskPreviewMeta(task, projectLabel, assigneeLabels)
}

function taskPreviewMeta(task: TaskRecord, projectLabel = task.projectId, assigneeLabels = task.assignees, options: { includeUpdatedAt?: boolean } = {}) {
  return joinMeta([
    enumOptionLabel(task.status),
    task.urgent ? 'Urgent' : undefined,
    projectLabel ? `Project: ${projectLabel}` : undefined,
    task.dueDate ? `Due: ${formatLocalDate(task.dueDate)}` : undefined,
    task.status === 'done' && task.completedAt ? `Completed: ${formatLocalDate(task.completedAt)}` : undefined,
    assigneeLabels.length > 0 ? `Assignees: ${assigneeLabels.join(', ')}` : undefined,
    options.includeUpdatedAt && task.updatedAt ? `Updated: ${formatLocalDate(task.updatedAt)}` : undefined,
  ])
}

export function noteMeta(note: NoteRecord, taskLabel = '', personLabels: readonly string[] = []) {
  return notePreviewMeta(note, taskLabel, personLabels, { includeUpdatedAt: true })
}

function notePreviewMeta(note: NoteRecord, taskLabel = '', personLabels: readonly string[] = [], options: { includeUpdatedAt?: boolean } = {}) {
  return joinMeta([
    taskLabel ? `Task: ${taskLabel}` : undefined,
    personLabels.length > 0 ? `People: ${personLabels.join(', ')}` : undefined,
    options.includeUpdatedAt && note.updatedAt ? formatLocalDate(note.updatedAt) : undefined,
    note.body ? `${note.body.slice(0, 120)}${note.body.length > 120 ? '...' : ''}` : undefined,
  ])
}

export function textFromThreadMessage(message: Pick<ThreadMessage, 'content'>) {
  return message.content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

export function splitPersonName(value: string) {
  const parts = value.trim().split(/\s+/).filter(Boolean)
  return {
    firstName: parts[0] ?? '',
    lastName: parts.slice(1).join(' '),
  }
}

export function personDisplayName(person: Pick<PersonRecord, 'firstName' | 'lastName'>) {
  return personNameFromParts(person.firstName, person.lastName)
}

export function withoutRecordKey<T>(record: Record<string, T>, key: string) {
  if (!(key in record)) return record
  const next = { ...record }
  delete next[key]
  return next
}

export function withoutRecordKeys<T>(record: Record<string, T>, keys: string[]) {
  if (!keys.some((key) => key in record)) return record
  const next = { ...record }
  keys.forEach((key) => {
    delete next[key]
  })
  return next
}

export function moveRecordKey<T>(record: Record<string, T>, oldKey: string, newKey: string) {
  const next = { ...record }
  let found = false
  for (const [key, value] of Object.entries(record)) {
    if (key !== oldKey) continue
    next[newKey] = value
    found = true
  }
  if (found) delete next[oldKey]
  else delete next[newKey]
  return next
}

export type ThreadAttachment = NonNullable<ThreadMessage['attachments']>[number]

/** The record a thread attachment names (slice B); its content is resolved per request. */
export function chatAttachmentFromThread(attachment: ThreadAttachment): ChatAttachment {
  const ref = chatAttachmentRefOf(attachment)
  const chip = sourceChipOf(attachment)
  return {
    sourceId: ref?.sourceId ?? attachment.id,
    fileName: ref?.fileName ?? attachment.name,
    name: attachment.name,
    type: attachment.type,
    ...(attachment.contentType ? { contentType: attachment.contentType } : {}),
    ...(chip ? { sourceChip: chip } : {}),
  }
}

export function isoFromThreadCreatedAt(value: ThreadMessage['createdAt']) {
  if (value instanceof Date) return value.toISOString()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? nowDate().toISOString() : date.toISOString()
}

export function threadMessagesToChatMessages(messages: readonly ThreadMessage[]): ChatMessage[] {
  return messages
    .filter((message) => message.role === 'system' || message.role === 'user' || message.role === 'assistant')
    .map((message) => ({
      id: message.id,
      role: message.role,
      content: textFromThreadMessage(message),
      attachments: message.attachments?.map(chatAttachmentFromThread),
      createdAt: isoFromThreadCreatedAt(message.createdAt),
    }))
    .filter((message) => message.content.trim() !== '' || (message.attachments?.length ?? 0) > 0)
}

export function schemaFieldType(field: ObjectFieldSchema) {
  if (field.type === 'id' || field.type === 'id[]') {
    return field.idPrefix ? `${field.type}<${field.idPrefix}>` : field.type
  }
  if (field.type === 'enum') return `enum<${field.enumValues?.join(' | ') ?? ''}>`
  return field.type
}

export function schemaFieldLineMode(field: ObjectFieldSchema) {
  return field.ui.lineMode === 'multiline' ? 'Multiline' : field.ui.lineMode === 'single-line' ? 'Single line' : '—'
}

export function isMultilineStringField(field: ObjectFieldSchema) {
  return field.ui.lineMode === 'multiline'
}

function markdownPreviewChipLabel(text: string, href: string) {
  const label = text.trim()
  if (label) return label
  return objectReferenceIdFromUrl(href) || href
}

/** Inline markdown links as chips. An image stays literal markdown. Code fences never reach here. */
function markdownPreviewInline(text: string, keyPrefix: string): ReactNode {
  const spans = markdownLinkSpans(text).filter((span) => span.start === 0 || text[span.start - 1] !== '!')
  if (spans.length === 0) return text
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const [spanIndex, span] of spans.entries()) {
    if (span.start > cursor) nodes.push(<Fragment key={`${keyPrefix}-t-${spanIndex}`}>{text.slice(cursor, span.start)}</Fragment>)
    const label = markdownPreviewChipLabel(span.text, span.href)
    nodes.push(
      <span key={`${keyPrefix}-chip-${spanIndex}`} className="array-reference-chip object-reference-chip markdown-preview-chip">
        <span className="object-reference-display">{label}</span>
      </span>,
    )
    cursor = span.end
  }
  if (cursor < text.length) nodes.push(<Fragment key={`${keyPrefix}-t-end`}>{text.slice(cursor)}</Fragment>)
  return nodes
}

export function renderMarkdownPreview(markdown: string) {
  const lines = markdown.split(/\r?\n/)
  const nodes: ReactNode[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (!line.trim()) {
      index += 1
      continue
    }
    const fence = line.match(/^```(.*)$/)
    if (fence) {
      const codeLines: string[] = []
      index += 1
      while (index < lines.length && !/^```/.test(lines[index] ?? '')) {
        codeLines.push(lines[index] ?? '')
        index += 1
      }
      if (index < lines.length) index += 1
      nodes.push(<pre key={`code:${index}`}><code>{codeLines.join('\n')}</code></pre>)
      continue
    }
    const hashes = /^#{1,3}/u.exec(line)?.[0] ?? ''
    const content = hashes ? restAfterSpace(line, hashes.length) : null
    if (content !== null) {
      const level = hashes.length
      const HeadingTag = `h${level}` as 'h1' | 'h2' | 'h3'
      nodes.push(<HeadingTag key={`heading:${index}`}>{markdownPreviewInline(content, `heading:${index}`)}</HeadingTag>)
      index += 1
      continue
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*[-*]\s+/, ''))
        index += 1
      }
      nodes.push(<ul key={`ul:${index}`}>{items.map((item, itemIndex) => <li key={`${item}:${itemIndex}`}>{markdownPreviewInline(item, `ul:${index}:${itemIndex}`)}</li>)}</ul>)
      continue
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*\d+\.\s+/, ''))
        index += 1
      }
      nodes.push(<ol key={`ol:${index}`}>{items.map((item, itemIndex) => <li key={`${item}:${itemIndex}`}>{markdownPreviewInline(item, `ol:${index}:${itemIndex}`)}</li>)}</ol>)
      continue
    }
    const paragraph: string[] = []
    while (
      index < lines.length
      && (lines[index] ?? '').trim()
      && !/^(#{1,3})\s+/.test(lines[index] ?? '')
      && !/^\s*[-*]\s+/.test(lines[index] ?? '')
      && !/^\s*\d+\.\s+/.test(lines[index] ?? '')
      && !/^```/.test(lines[index] ?? '')
    ) {
      paragraph.push(lines[index] ?? '')
      index += 1
    }
    nodes.push(<p key={`p:${index}`}>{markdownPreviewInline(paragraph.join(' '), `p:${index}`)}</p>)
  }
  return <div className="markdown-text markdown-preview">{nodes.length > 0 ? nodes : <p></p>}</div>
}

export function missingReferenceMessage(field: ObjectFieldSchema) {
  const target = field.references ? objectSchemas[field.references].kind : field.label.toLowerCase()
  return `${field.label} must match an existing ${target}.`
}

export function duplicateFieldMessage(field: ObjectFieldSchema) {
  return `${field.label} must be unique.`
}

export function schemaRelationship(field: ObjectFieldSchema) {
  if (!field.references) return ''
  const target = objectSchemas[field.references]
  return `${field.key} -> ${target.tableName}.id`
}

/**
 * Builds a task editor draft by overlaying per-field `draftField` reads on top
 * of the canonical {@link taskToEditorDraft} result. Each field falls back to
 * the underlying task value when no draft is staged.
 */
export function taskEditorDraftFromField(
  task: TaskRecord,
  draftField: (id: string, key: string, fallback: unknown) => unknown,
): TaskEditorDraft {
  const base = taskToEditorDraft(task)
  return Object.fromEntries(Object.entries(base).map(([key, value]) => [key, draftField(task.id, key, value)])) as TaskEditorDraft
}

/**
 * The status change's patch, through the task's save transforms. `owners` are the task's
 * real people and teams: a team-owned task is not anyone's personally, so moving it to
 * open never makes the current user its assignee (kinds/task.kind.toml
 * `assignCurrentUserWhenInProgress`).
 */
export function taskStatusDraftPatch(
  status: TaskRecord['status'],
  today = localDateKey(),
  owners: { readonly assignees?: readonly string[]; readonly assigneeTeams?: readonly string[] } = {},
  currentUserId = '',
): Pick<TaskEditorDraft, 'status' | 'completedAt'> & Partial<Pick<TaskEditorDraft, 'assignees'>> {
  const assignees = owners.assignees ?? []
  const transformed: TaskRecord = applyObjectSaveTransforms('task', recordWithDefaults('task', {
    id: 'task_draft',
    name: '',
    status,
    assignees: [...assignees],
    assigneeTeams: [...(owners.assigneeTeams ?? [])],
    urgent: false,
    completedAt: '',
    createdAt: '',
    updatedAt: '',
  }), { today, currentUserId })
  const patch: Pick<TaskEditorDraft, 'status' | 'completedAt'> & Partial<Pick<TaskEditorDraft, 'assignees'>> = {
    status,
    completedAt: transformed.completedAt ?? '',
  }
  if (transformed.assignees.join(',') !== assignees.join(',')) patch.assignees = [...transformed.assignees]
  return patch
}

export function quoteSqlIdentifier(identifier: string) {
  return `"${identifier.replace(/"/g, '""')}"`
}

export function acceptedTranscript(result: { text: string; accepted?: boolean }) {
  return result.accepted !== false && Boolean(result.text.trim())
}

export function isNoSpeechTranscriptResult(result: { reason?: string }) {
  return result.reason === 'no-speech'
}

/** @notObjectKind assistant slash-command verbs (some share a kind's name) */
const assistantExecutableCommandNames = new Set(['task', 'note', 'person', 'project', 'context', 'transcript', 'search'])

export function extractExecutableSlashCommandFromModelText(text: string) {
  const blocks = taggedBlocks(text, /<poutine_execute_command>/gi, /<\/poutine_execute_command>/gi)
  for (const block of blocks) {
    const command = firstExecutableSlashCommandInBlock(block)
    if (command) return command
  }
  return null
}

export function firstExecutableSlashCommandInBlock(block: string) {
  const lines = block.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trim()
    const command = parseSlashCommand(line)
    if (!assistantExecutableCommandNames.has(command.name)) continue
    const args = [command.args]
    for (const nextLine of lines.slice(index + 1)) {
      const trimmed = nextLine.trim()
      if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('<') || trimmed.startsWith('```')) break
      if (/^\w+:\s*\S/.test(trimmed)) args.push(trimmed)
    }
    return `/${command.name} ${args.filter(Boolean).join(' ')}`.trim()
  }
  return null
}
