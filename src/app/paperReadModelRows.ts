import { queryObjectReadModelListRows, type ObjectReadModelListQueryInput, type ObjectReadModelListQueryResult, type ReadModelListQuerySource } from './readModelListRows'

export function queryPaperReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ObjectReadModelListQueryInput<'paper'>,
): ObjectReadModelListQueryResult<'paper'> {
  return queryObjectReadModelListRows(readModel, input, {
    kind: 'paper',
    today: input.today,
  })
}
