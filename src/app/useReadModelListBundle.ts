import type { ReadModelListQuerySource } from './readModelListRows'
import { queryReadModelListRowsWithSearchRows } from './readModelSearchRows'
import type { ReadModelListKind, ReadModelListRow } from '../services/readModel'

export function readModelListBundle<K extends ReadModelListKind, Input, Result extends { rows: ReadModelListRow<K>[] }>(
  kind: K,
  queryRows: (readModel: ReadModelListQuerySource | null | undefined, input: Input) => Result,
  readModel: ReadModelListQuerySource | null | undefined,
  input: Input,
) {
  return queryReadModelListRowsWithSearchRows(kind, queryRows, readModel, input)
}
