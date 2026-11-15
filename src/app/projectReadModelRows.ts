import { queryObjectReadModelListRows, type ObjectReadModelListQueryInput, type ObjectReadModelListQueryResult, type ReadModelListQuerySource } from './readModelListRows'

export function queryProjectReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ObjectReadModelListQueryInput<'project'>,
): ObjectReadModelListQueryResult<'project'> {
  return queryObjectReadModelListRows(readModel, input, {
    kind: 'project',
    today: input.today,
  })
}
