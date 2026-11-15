import { vi } from 'vitest'
import type { ListQueryInput, ListQueryResult, ReadModelListKind, ReadModelListRow } from '../services/readModel'
import type { PoutineIndex } from '../services/sqliteIndex'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { objectKindForId } from '../domain/objectKindConfig'
import { createTestVault } from './testVaultFactory'
import { fakeReadModelView, type FakeReadModelHandlers } from './readModelTestClient'
import type { ReadModelView } from '../services/readModel/client/types'

/** A `listRows` answer for one list query (what a spy stands in for). */
export type ReadModelListRowsHandler = <K extends ReadModelListKind>(input: ListQueryInput<K>) => ListQueryResult<ReadModelListRow<K>>

export type ReadModelRowsByKind = Partial<{
  [K in ReadModelListKind]: ReadModelListRow<K>[]
}>

export function readModelListResult<K extends ReadModelListKind>(
  input: ListQueryInput<K>,
  rows: ReadModelListRow<K>[] = [],
  options: { error?: string; totalCount?: number } = {},
): ListQueryResult<ReadModelListRow<K>> {
  const totalCount = options.totalCount ?? rows.length
  return {
    rows,
    totalCount,
    page: input.page,
    diagnostics: {
      queryName: `${input.kind}.list`,
      durationMs: 0,
      rowCount: rows.length,
    },
    ...(options.error ? { error: options.error } : {}),
  }
}

export function readModelQueryListRowsSpy(
  handler?: <K extends ReadModelListKind>(input: ListQueryInput<K>) => ListQueryResult<ReadModelListRow<K>>,
) {
  return vi.fn(<K extends ReadModelListKind>(input: ListQueryInput<K>) => (
    handler ? handler(input) : readModelListResult(input)
  )) as unknown as ReadModelListRowsHandler & ReturnType<typeof vi.fn>
}

export function readModelQueryListRowsByKindSpy(
  rowsByKind: ReadModelRowsByKind,
  options: { errorForKind?: Partial<Record<ReadModelListKind, string>> } = {},
) {
  return readModelQueryListRowsSpy((input) => {
    const rows = (rowsByKind[input.kind] ?? []) as ReadModelListRow<typeof input.kind>[]
    return readModelListResult(input, rows, { error: options.errorForKind?.[input.kind] })
  })
}

/**
 * A read-model view whose `listRows` answers come from `queryListRows` (a spy: tests assert
 * the list queries it was asked) and whose other operations answer from `handlers`.
 */
export function readModelQuerySource(
  queryListRows: ReadModelListRowsHandler = readModelQueryListRowsSpy(),
  handlers: FakeReadModelHandlers = {},
): ReadModelView {
  return fakeReadModelView({ ...handlers, listRows: ({ input }) => queryListRows(input) as never })
}

/**
 * A real SQLite read model built the way the app builds one: the objects are
 * written as files into a test vault (`createTestVault`) and indexed by a full
 * rebuild. Filters, search, sort, archive and limits are the real SQL, so a
 * test that asserts filter or search behaviour can't pass against a fake that
 * ignores them (TEST-1). The vault is removed after the test.
 */
export async function testVaultReadModel(objects: ReadonlyArray<{ kind: ObjectKind; object: WorkspaceObject }>): Promise<PoutineIndex> {
  const vault = createTestVault({ objects: [...objects] })
  const { index } = await vault.rebuildIndex({ writeIndex: () => false })
  return index
}

/** `testVaultReadModel` for objects whose kind follows from their id. */
export async function testVaultReadModelOf(objects: readonly WorkspaceObject[]): Promise<PoutineIndex> {
  return testVaultReadModel(objects.map((object) => {
    const kind = objectKindForId(object.id)
    if (!kind) throw new Error(`No object kind for id ${object.id}.`)
    return { kind, object }
  }))
}
