import type { ObjectKind } from '../../domain/types'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { schemaKindEditorState } from '../../domain/objectEditorState'
import { vaultWriteErrorEntry } from '../../services/vaultFileErrorMessage'
import type { KindRecord, KindSaveHooks } from '../kindHooks/kindSaveHooks'
import { kindSaveFields, type KindSaveContext, type KindSaveSpec } from './kindSave'

type SpecReads<K extends ObjectKind> = Pick<KindSaveContext<K>, 'records' | 'draftField'>

/** A kind with no save hooks: the whole spec. */
export function defaultKindSaveSpec<K extends ObjectKind>(kind: K, reads: SpecReads<K>): KindSaveSpec<K> {
  const draftField = reads.draftField as <T>(objectKey: string, field: string, fallback: T) => T
  return {
    kind,
    fields: kindSaveFields(kind),
    isValid: (record) => schemaKindEditorState(kind, record, reads.records, draftField).valid,
    saveErrorEntry: (path, error) => vaultWriteErrorEntry(path, error, 'object-save-failed', kind),
    blankRecord: (objectId) => createBlankObjectRecord(kind, { id: objectId } as Partial<KindRecord<K>>),
  }
}

/** The defaults, with each declared hook bound to the context in its place (last). */
export function assembleKindSaveSpec<K extends ObjectKind, C>(kind: K, hooks: KindSaveHooks<K, C>, hookContext: C, reads: SpecReads<K>): KindSaveSpec<K>
export function assembleKindSaveSpec(kind: ObjectKind, hooks: Readonly<Record<string, unknown>>, hookContext: unknown, reads: SpecReads<ObjectKind>): unknown {
  const bound = Object.entries(hooks).map(([name, fn]): [string, unknown] => [name, (...args: unknown[]) => (fn as (...all: unknown[]) => unknown)(...args, hookContext)])
  return { ...defaultKindSaveSpec(kind, reads), ...Object.fromEntries(bound) }
}
