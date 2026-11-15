import { queryObjectReadModelListRows, type ObjectReadModelListQueryInput, type ObjectReadModelListQueryResult, type ReadModelListQuerySource } from './readModelListRows'

export function queryNoteReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ObjectReadModelListQueryInput<'note'>,
): ObjectReadModelListQueryResult<'note'> {
  return queryObjectReadModelListRows(readModel, input, {
    kind: 'note',
  })
}
