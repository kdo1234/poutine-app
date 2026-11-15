import { queryObjectReadModelListRows, type ObjectReadModelListQueryInput, type ObjectReadModelListQueryResult, type ReadModelListQuerySource } from './readModelListRows'

export function queryPersonReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ObjectReadModelListQueryInput<'person'>,
): ObjectReadModelListQueryResult<'person'> {
  return queryObjectReadModelListRows(readModel, input, {
    kind: 'person',
    today: input.today,
  })
}
