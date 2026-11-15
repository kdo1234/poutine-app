import { objectSchemas } from './objectSchemas'
import type { KindRecord, NewRecord, ObjectKind } from './types'

/** A record being built, with every defaulted field its kind's schema fills on read (S10). */
export function recordWithDefaults<K extends ObjectKind>(kind: K, value: NewRecord<K>): KindRecord<K>
export function recordWithDefaults(kind: ObjectKind, value: Record<string, unknown>): unknown {
  const filled: Record<string, unknown> = { ...value }
  for (const field of objectSchemas[kind].fields) {
    if (filled[field.key] === undefined && field.default !== undefined) filled[field.key] = field.default
  }
  return filled
}
