import { isObjectKind } from '../domain/objectKindConfig'
import { objectSchemas, vaultPathForObject } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import { loadObjectForWrite, type ObjectWriteLoadSource } from './objectWriteLoad'
import { persistOptimisticObjectUpdate, type OptimisticObjectUpdateDeps } from './optimisticObjectUpdateActions'

import type { NoteRecord, TaskRecord } from '../domain/types'
import type { VaultChatContext } from '../services/chatVault'
import { buildChatLinkedObjectsModel, type ChatLinkedObjectsModel } from './chatLinkedObjects'
import { queryChatSearchRows } from './chatReadModelRows'
import { queryNoteReadModelRows } from './noteReadModelRows'
import { objectReferenceResolverInput, type ObjectReferenceRecordsInput } from './objectReferenceResolverInput'
import { mergeRecordsById, objectRecordsFromConfiguredReadModelRows, READ_MODEL_RELATED_LIST_LIMIT } from './readModelListRows'
import { queryTaskReadModelRows } from './taskReadModelRows'
import { nowDate } from '../domain/dateKeys'
/**
 * Inline edits of a chat's linked objects (a task's name, a note's body).
 * The edited field is the kind's schema `displayField` (KIND-2: no per-kind
 * branches), and the object is loaded from its vault file before the write
 * (READ-3), never from a capped list: an object that can't be loaded is
 * reported, not silently skipped (STORE-4). Failures reject, so the inline
 * editor stays open and shows the message.
 */

/** A chat linked object; its kind may also be a chat or a day, which have no inline edit. */
export type LinkedObjectTextItem = { kind: string; id: string }

export type ChatLinkedObjectActionDeps = ObjectWriteLoadSource & {
  workspaceReady: boolean
  /** The optimistic save (drafts patched first, restored on failure). */
  optimisticUpdate: OptimisticObjectUpdateDeps
}

/** The text field an inline edit of `kind` changes: its schema display field, when that is free text. */
export function linkedObjectTextField(kind: ObjectKind): string | null {
  const schema = objectSchemas[kind]
  const field = schema.fields.find((entry) => entry.key === schema.displayField)
  return field && (field.type === 'string' || field.type === 'text') ? field.key : null
}

export async function updateLinkedObjectText(deps: ChatLinkedObjectActionDeps, item: LinkedObjectTextItem, text: string): Promise<void> {
  if (!deps.workspaceReady) return
  const kind = item.kind
  const field = isObjectKind(kind) ? linkedObjectTextField(kind) : null
  if (!isObjectKind(kind) || !field) throw new Error(`A ${kind} can't be edited inline.`)
  const path = vaultPathForObject(kind, item.id)
  const loaded = await loadObjectForWrite(deps, kind, item.id)
  if (loaded.status === 'error') throw new Error(loaded.message)
  const existing = loaded.object
  if ((existing as unknown as Record<string, unknown>)[field] === text) return
  const updated = { ...existing, [field]: text, updatedAt: nowDate().toISOString() }
  await persistOptimisticObjectUpdate(deps.optimisticUpdate, { kind, previous: existing, updated, errorPath: path, draftPatch: { [field]: text } })
}

export type ChatLinkedObjectsSource = {
  readModel: Parameters<typeof queryNoteReadModelRows>[0]
  today: string
  /** Loaded notes and tasks: newer than their indexed rows (unsaved edits). */
  noteRecords: readonly NoteRecord[]
  taskRecords: readonly TaskRecord[]
  chatContext: (chatId: string) => VaultChatContext | undefined
  /** Label sources for the linked objects (READ-1 Known gap: loaded records). */
  labelRecords: Omit<ObjectReferenceRecordsInput, 'tasks' | 'notes' | 'chats'>
}

/** The notes and tasks a chat created (indexed by `sourceChatId`, bounded), with its context objects. */
export function linkedObjectsForChat(source: ChatLinkedObjectsSource, chatId: string): ChatLinkedObjectsModel {
  const indexedNotes = objectRecordsFromConfiguredReadModelRows('note', queryNoteReadModelRows(source.readModel, {
    filters: { archive: 'withArchived' },
    extraFilters: { sourceChatId: chatId },
    limit: READ_MODEL_RELATED_LIST_LIMIT,
  }).rows)
  const indexedTasks = objectRecordsFromConfiguredReadModelRows('task', queryTaskReadModelRows(source.readModel, {
    filters: { archive: 'withArchived', status: 'all' },
    extraFilters: { sourceChatId: chatId },
    today: source.today,
    limit: READ_MODEL_RELATED_LIST_LIMIT,
  }).rows)
  const notes = mergeRecordsById(indexedNotes, source.noteRecords)
  const tasks = mergeRecordsById(indexedTasks, source.taskRecords)
  return buildChatLinkedObjectsModel({
    chatId,
    notes,
    tasks,
    chatContext: source.chatContext(chatId),
    references: objectReferenceResolverInput({ ...source.labelRecords, tasks, notes, chats: queryChatSearchRows(source.readModel) }),
  })
}
