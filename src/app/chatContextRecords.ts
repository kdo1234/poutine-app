import type { ObjectKind, ObjectKindRecordMap, WorkspaceObject } from '../domain/types'
import { objectRecordForIdFromReadModel, type ReadModelListQuerySource } from './readModelListRows'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader } from '../services/readModel/client/types'
import { logRuntimeError } from '../services/logger'

/**
 * The record a chat-context slot names: the loaded object when it is in hand
 * (unsaved edits, full fields), else a single-object read-model lookup, so a
 * context object that is not loaded still shows and still reaches the prompt.
 * Undefined for an empty id or an id the vault does not have.
 */
export function chatContextRecordFor<K extends ObjectKind>(
  kind: K,
  id: string,
  loaded: ReadonlyMap<string, ObjectKindRecordMap[K]>,
  readModel: ReadModelListQuerySource | null | undefined,
): ObjectKindRecordMap[K] | undefined {
  const trimmed = id.trim()
  if (!trimmed) return undefined
  return loaded.get(trimmed) ?? objectRecordForIdFromReadModel(readModel, { kind, id: trimmed }) ?? undefined
}

export type ChatContextRecordLookup = <K extends ObjectKind>(kind: K, id: string) => ObjectKindRecordMap[K] | undefined

/** `chatContextRecordFor` bound to the loaded objects (any kind; KIND-2) and one read model. */
export function chatContextRecordLookup(
  loadedObject: (kind: ObjectKind, id: string) => WorkspaceObject | undefined,
  readModel: ReadModelListQuerySource | null | undefined,
): ChatContextRecordLookup {
  return <K extends ObjectKind>(kind: K, id: string) => {
    const trimmed = id.trim()
    if (!trimmed) return undefined
    return (loadedObject(kind, trimmed) as ObjectKindRecordMap[K] | undefined) ?? objectRecordForIdFromReadModel(readModel, { kind, id: trimmed }) ?? undefined
  }
}

/** A context slot's record resolved when a message is sent: loaded, else read through the reader (awaited). */
export type ChatContextRecordResolver = <K extends ObjectKind>(kind: K, id: string) => Promise<ObjectKindRecordMap[K] | undefined>

/**
 * `chatContextRecordLookup` at send time: the loaded object when it is in hand, else the object
 * read from its file (`loadObject`: the whole record, a note's body included), else the
 * single-object read-model lookup fetched through the reader (never the render view's answer
 * so far, which may still be loading or out of date). A failed read leaves the slot empty.
 */
export function chatContextRecordResolver(
  loadedObject: (kind: ObjectKind, id: string) => WorkspaceObject | undefined,
  reader: ReadModelReader | null | undefined,
  loadObject?: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>,
): ChatContextRecordResolver {
  return async <K extends ObjectKind>(kind: K, id: string) => {
    const trimmed = id.trim()
    if (!trimmed) return undefined
    const loaded = loadedObject(kind, trimmed) as ObjectKindRecordMap[K] | undefined
    if (loaded) return loaded
    // The object read from its file by id: a read-model row leaves out a note's body (PF2).
    const fromFile = loadObject ? await loadObject(kind, trimmed).catch((error: unknown) => { logRuntimeError('vault.context_object_read_failed', error); return null }) : null
    if (fromFile) return fromFile as ObjectKindRecordMap[K]
    if (!reader) return undefined
    return (await resolveReadModelView(reader, (view) => objectRecordForIdFromReadModel(view, { kind, id: trimmed })).catch((error: unknown) => { logRuntimeError('index.context_record_read_failed', error); return null })) ?? undefined
  }
}
