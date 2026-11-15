import type { KindRecords } from '../domain/workspaceObjects'
import { normalizeObjectReferenceId, objectReferenceKindFromId, resolveObjectReference } from '../domain/objectReferences'
import { isObjectKind } from '../domain/objectKindConfig'
import { indexedReferenceLabel, objectReferenceResolutionFor } from './objectReferenceResolution'
import type {
  NoteRecord, TaskRecord,
} from '../domain/types'
import { createNote } from '../domain/markdown'
import type { ChatMessageClip } from './chatMessageClip'
import type { ReadModelView } from '../services/readModel/client/types'
import { queryChatSearchRows } from './chatReadModelRows'
import { objectReferenceResolverInput } from './objectReferenceResolverInput'
import { mergedAwayPersonSurvivorId } from './personReferenceReadModel'

interface ObjectReferenceLabelDeps {
  readModel: ReadModelView | null | undefined
  records: Pick<KindRecords, 'person' | 'project' | 'transcript' | 'paper' | 'source'>
  tasks: TaskRecord[]
  notes: NoteRecord[]
}

/**
 * The label of any object id (dock items, query tools, chat context). Loaded
 * objects answer first (unsaved edits); any other object kind is labelled by
 * the whole-vault reference resolution (READ-1), so an object outside the
 * loaded lists shows its name, not its id.
 */
/**
 * Whether a bare id in chat text is a real object (B3). Days always exist.
 * An unknown id is not a task, so it does not exist.
 */
export function makeObjectReferenceExists(deps: ObjectReferenceLabelDeps) {
  return function objectReferenceExists(id: string) {
    const normalized = normalizeObjectReferenceId(id)
    const kind = objectReferenceKindFromId(normalized)
    if (!kind) return false
    if (kind === 'day') return true
    if (kind === 'chat') {
      const rows = [
        ...queryChatSearchRows(deps.readModel),
        ...queryChatSearchRows(deps.readModel, { search: normalized }),
      ]
      return rows.some((row) => row.id === normalized)
    }
    const loaded = resolveObjectReference({ id: normalized, kind }, objectReferenceResolverInput(deps))
    if (loaded.exists) return true
    if (!isObjectKind(kind)) return false
    if (indexedReferenceLabel(objectReferenceResolutionFor(deps.readModel).forKind(kind), normalized) !== '') return true
    // A merged-away person id is still a real object: the survivor (FR74).
    return Boolean(mergedAwayPersonSurvivorId(deps.readModel, normalized))
  }
}

export function makeObjectReferenceLabel(deps: ObjectReferenceLabelDeps) {
  return function objectReferenceLabel(id: string) {
    const normalized = normalizeObjectReferenceId(id)
    const chatRows = [
      ...queryChatSearchRows(deps.readModel),
      ...queryChatSearchRows(deps.readModel, { search: normalized }),
    ].map((row) => ({ remoteId: row.id, title: row.title, path: row.path }))
    const loaded = resolveObjectReference({ id: normalized }, objectReferenceResolverInput({
      ...deps,
      chats: chatRows,
    }))
    if (loaded.exists || !isObjectKind(loaded.kind)) return loaded.title
    const labeledId = mergedAwayPersonSurvivorId(deps.readModel, loaded.id) ?? loaded.id
    return indexedReferenceLabel(objectReferenceResolutionFor(deps.readModel).forKind(loaded.kind), labeledId) || (labeledId === loaded.id ? loaded.title : labeledId)
  }
}

function titleFromChatMessageClip(text: string, fallback: string) {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find(Boolean)
    ?.slice(0, 80)
    || fallback
}

export function noteFromChatMessageClip(clip: ChatMessageClip, taskId?: string): NoteRecord {
  const note = createNote(titleFromChatMessageClip(clip.text, 'Chat note'), clip.text)
  return {
    ...note,
    taskId,
    sourceChatId: clip.chatId,
    sourceChatMessageId: clip.messageId,
  }
}
