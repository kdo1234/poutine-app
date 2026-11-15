import type { ObjectKind } from './types'
import { objectKinds } from './objectKindConfig'

export { uniqueObjectReferenceIds } from './objectReferenceIds'

export type ObjectReferenceKind = ObjectKind | 'chat'

/** Every kind an object reference can name: the object kinds and chats (read lazily: objectSchemas imports this module). */
export function objectReferenceKinds(): readonly ObjectReferenceKind[] {
  return [...objectKinds, 'chat']
}

export function emptyObjectReferenceIdSets(): Record<ObjectReferenceKind, Set<string>> {
  return Object.fromEntries(
    objectReferenceKinds().map((kind) => [kind, new Set<string>()]),
  ) as Record<ObjectReferenceKind, Set<string>>
}

export function objectReferenceIdSetsByKind(
  recordsByKind: Record<ObjectKind, readonly { id: string }[]>,
  chats: readonly { id: string }[] = [],
): Record<ObjectReferenceKind, Set<string>> {
  const output = emptyObjectReferenceIdSets()
  for (const kind of objectReferenceKinds()) {
    if (kind === 'chat') continue
    output[kind] = new Set(recordsByKind[kind].map((record) => record.id))
  }
  output.chat = new Set(chats.map((chat) => chat.id))
  return output
}
