import { queryObjectReadModelListRows, type ObjectReadModelListQueryInput, type ObjectReadModelListQueryResult, type ReadModelListQuerySource } from './readModelListRows'

export function querySourceReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ObjectReadModelListQueryInput<'source'>,
): ObjectReadModelListQueryResult<'source'> {
  return queryObjectReadModelListRows(readModel, input, {
    kind: 'source',
  })
}
