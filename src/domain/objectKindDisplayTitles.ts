import type { ObjectKind, ObjectKindRecordMap } from './types'
import { objectReferenceTitle } from './objectTitles'

/** A kind's record display title, from the one title owner (KIND-2, UI-2: no per-kind overrides). */
export function objectKindDisplayTitle<K extends ObjectKind>(kind: K): (record: ObjectKindRecordMap[K]) => string {
  return (record) => objectReferenceTitle(kind, record)
}
