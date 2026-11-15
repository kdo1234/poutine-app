import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind, ObjectKindRecordMap } from '../domain/types'
import type { DeleteOutcome } from './objectRemove'

type DeletableRecord = { id: string }

export type ObjectDeleteOps = {
  find: (id: string) => DeletableRecord | undefined
  remove: (record: DeletableRecord, options?: { confirm?: boolean }) => Promise<DeleteOutcome>
}

export interface ObjectDeleteOpsDeps {
  byKind: { [K in ObjectKind]: Map<string, ObjectKindRecordMap[K]> }
  /** The generic remove (`removeObjects`) of one record of `kind`. */
  remove: (kind: ObjectKind, record: DeletableRecord, options?: { confirm?: boolean }) => Promise<DeleteOutcome>
  /** A project alone first offers to move its children up. */
  projectRemove: (record: DeletableRecord, options?: { confirm?: boolean }) => Promise<DeleteOutcome>
}

export function makeObjectDeleteOps(deps: ObjectDeleteOpsDeps): Record<ObjectKind, ObjectDeleteOps> {
  const ops = <K extends ObjectKind>(kind: K): ObjectDeleteOps => ({
    find: (id) => deps.byKind[kind].get(id),
    remove: (record, options) => deps.remove(kind, record, options),
  })
  const own: ReadonlyMap<ObjectKind, ObjectDeleteOps['remove']> = new Map([['project', deps.projectRemove]])
  return Object.fromEntries(objectKinds.map((kind) => [kind, { ...ops(kind), ...(own.has(kind) ? { remove: own.get(kind) } : {}) }])) as Record<ObjectKind, ObjectDeleteOps>
}
