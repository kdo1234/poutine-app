/**
 * Records hydrated from read-model rows are partial: a row carries only the list columns, so
 * a field the read model leaves out (`storage: 'excluded'` and not a join, e.g. a card's
 * `reviewLog`, a task's `sourceQuoteText`) comes back as its schema default. Saving such a
 * record back as the whole object would overwrite the file's value with that default
 * (STORE-4). `objectRecordFromConfiguredReadModelRow` marks every record it builds for a kind
 * with such fields, and the save paths refuse a marked record (`assertNotPartialRowRecord`:
 * the save boundary and the mutation coordinator, which also checks a save's `previous`, the
 * usual source of a spread `{ ...row, ...patch }`). A write must start from the object read
 * from its file (READ-3).
 */
import type { ObjectKind } from '../../domain/types'

const partialRecords = new WeakMap<object, readonly string[]>()

/** Marks `record` as built from a read-model row that leaves out `omittedFields`. */
export function markPartialRowRecord<T extends object>(record: T, omittedFields: readonly string[]): T {
  if (omittedFields.length > 0) partialRecords.set(record, omittedFields)
  return record
}

/** The fields a row-built record lacks, or undefined for a record that is not one. */
export function partialRowRecordFields(record: unknown): readonly string[] | undefined {
  return record !== null && typeof record === 'object' ? partialRecords.get(record) : undefined
}

const rowBodyLengths = new WeakMap<object, number>()

/**
 * Records `record`'s body length from its row (`bodyLength`): a row-built record's body is the
 * excerpt (PF2), so what is measured from the whole body (a transcript's duration) reads this.
 */
export function markRowRecordBodyLength<T extends object>(record: T, bodyLength: unknown): T {
  if (typeof bodyLength === 'number') rowBodyLengths.set(record, bodyLength)
  return record
}

/** The body length of a row-built record, or undefined for a record read from its file. */
export function rowRecordBodyLength(record: unknown): number | undefined {
  return record !== null && typeof record === 'object' ? rowBodyLengths.get(record) : undefined
}

/** Throws when `record` was built from a read-model row that leaves out fields of its kind. */
export function assertNotPartialRowRecord(kind: ObjectKind, record: unknown): void {
  const fields = partialRowRecordFields(record)
  if (!fields) return
  const id = record && typeof record === 'object' && typeof (record as { id?: unknown }).id === 'string' ? (record as { id: string }).id : ''
  throw new Error(`Refusing to save ${kind} ${id} from a read-model row: the row leaves out ${fields.join(', ')}, so saving it would overwrite the file's values. Read the object from its file first.`)
}
