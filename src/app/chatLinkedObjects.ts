import type { ObjectReferenceKind, ObjectReferenceResolverInput } from '../domain/objectReferences'
import { resolveObjectReference } from '../domain/objectReferences'
import { objectKindUiLabel } from '../domain/objectKindConfig'
import type { NoteRecord, TaskRecord } from '../domain/types'
import type { VaultChatContext } from '../services/chatVault'

export type ChatLinkedObjectItem = {
  kind: ObjectReferenceKind
  id: string
  title: string
  /** The text an inline edit changes (the kind's schema display field); set only for kinds that edit inline. */
  editableText?: string
  source: 'message' | 'context'
  sourceMessageId?: string
  sourceNoteId?: string
  subtitle?: string
}

export type ChatLinkedObjectsModel = {
  byMessageId: Record<string, ChatLinkedObjectItem[]>
  contextItems: ChatLinkedObjectItem[]
  totalCount: number
}

export const emptyChatLinkedObjectsModel: ChatLinkedObjectsModel = {
  byMessageId: {},
  contextItems: [],
  totalCount: 0,
}

type ChatLinkedObjectsInput = {
  chatId: string
  notes: readonly NoteRecord[]
  tasks: readonly TaskRecord[]
  chatContext?: VaultChatContext
  references?: ObjectReferenceResolverInput
}

export function buildChatLinkedObjectsModel({
  chatId,
  notes,
  tasks,
  chatContext,
  references = {},
}: ChatLinkedObjectsInput): ChatLinkedObjectsModel {
  if (!chatId) return emptyChatLinkedObjectsModel

  const byMessageId: Record<string, ChatLinkedObjectItem[]> = {}
  const taskById = new Map(tasks.map((task) => [task.id, task]))
  const taskIdsByMessageId = new Map<string, Set<string>>()

  for (const note of notes) {
    if (note.sourceChatId !== chatId || !note.sourceChatMessageId) continue
    const messageId = note.sourceChatMessageId
    const bucket = byMessageId[messageId] ?? []
    bucket.push(linkedItem('note', note.id, 'message', references, {
      editableText: note.body,
      sourceMessageId: messageId,
      subtitle: 'Note',
    }))

    if (note.taskId && taskById.has(note.taskId)) {
      const seenTaskIds = taskIdsByMessageId.get(messageId) ?? new Set<string>()
      if (!seenTaskIds.has(note.taskId)) {
        seenTaskIds.add(note.taskId)
        taskIdsByMessageId.set(messageId, seenTaskIds)
        bucket.push(linkedItem('task', note.taskId, 'message', references, {
          editableText: taskById.get(note.taskId)?.name ?? '',
          sourceMessageId: messageId,
          sourceNoteId: note.id,
          subtitle: 'Task',
        }))
      }
    }

    byMessageId[messageId] = bucket
  }

  for (const task of tasks) {
    if (task.sourceChatId !== chatId || !task.sourceChatMessageId) continue
    const messageId = task.sourceChatMessageId
    const seenTaskIds = taskIdsByMessageId.get(messageId) ?? new Set<string>()
    if (seenTaskIds.has(task.id)) continue
    seenTaskIds.add(task.id)
    taskIdsByMessageId.set(messageId, seenTaskIds)
    const bucket = byMessageId[messageId] ?? []
    bucket.push(linkedItem('task', task.id, 'message', references, {
      editableText: task.name,
      sourceMessageId: messageId,
      subtitle: 'Task',
    }))
    byMessageId[messageId] = bucket
  }

  const contextItems = chatContextItems(chatId, chatContext, references)
  const messageCount = Object.values(byMessageId).reduce((total, items) => total + items.length, 0)
  return {
    byMessageId,
    contextItems,
    totalCount: messageCount + contextItems.length,
  }
}

function chatContextItems(
  activeChatId: string,
  context: VaultChatContext | undefined,
  references: ObjectReferenceResolverInput,
): ChatLinkedObjectItem[] {
  if (!context) return []
  const candidates: Array<{ kind: ObjectReferenceKind; id?: string; subtitle: string }> = [
    { kind: 'person', id: context.personId, subtitle: 'Person' },
    { kind: 'project', id: context.projectId, subtitle: 'Project' },
    { kind: 'task', id: context.taskId, subtitle: 'Task' },
    { kind: 'note', id: context.noteId, subtitle: context.noteExcerpt?.trim() ? 'Note selection' : 'Note' },
    { kind: 'transcript', id: context.transcriptId, subtitle: 'Transcript' },
    { kind: 'paper', id: context.paperId, subtitle: 'Paper' },
    { kind: 'source', id: context.sourceId, subtitle: 'Source' },
    { kind: 'chat', id: context.chatId && context.chatId !== activeChatId ? context.chatId : undefined, subtitle: 'Chat' },
    { kind: 'day', id: context.date, subtitle: 'Day' },
    ...(context.objectKind && context.objectId ? [{ kind: context.objectKind, id: context.objectId, subtitle: objectKindUiLabel(context.objectKind) }] : []),
  ]

  return candidates
    .filter((candidate): candidate is { kind: ObjectReferenceKind; id: string; subtitle: string } => Boolean(candidate.id))
    .map((candidate) => linkedItem(candidate.kind, candidate.id, 'context', references, { subtitle: candidate.subtitle }))
}

function linkedItem(
  kind: ObjectReferenceKind,
  id: string,
  source: ChatLinkedObjectItem['source'],
  references: ObjectReferenceResolverInput,
  extras: Pick<ChatLinkedObjectItem, 'editableText' | 'sourceMessageId' | 'sourceNoteId' | 'subtitle'> = {},
): ChatLinkedObjectItem {
  const referenceId = kind === 'day' && !id.startsWith('date:') ? `date:${id}` : id
  const resolved = resolveObjectReference({ kind, id: referenceId }, references)
  return {
    kind,
    id: resolved.id,
    title: resolved.title,
    source,
    ...extras,
  }
}
