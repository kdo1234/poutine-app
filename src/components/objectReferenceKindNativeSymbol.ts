import type { ObjectReferenceKind } from '../domain/objectReferences'
import { objectKindNativeSymbol } from '../domain/objectKindConfig'

/** The native (SF Symbol) twin of ObjectReferenceKindIcon. */
export function objectReferenceKindNativeSymbol(kind: ObjectReferenceKind): string {
  if (kind === 'chat') return 'message'
  if (kind === 'day') return 'calendar'
  return objectKindNativeSymbol(kind)
}
