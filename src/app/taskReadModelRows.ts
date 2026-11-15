import { queryObjectReadModelListRows, type ObjectReadModelListQueryInput, type ObjectReadModelListQueryResult, type ReadModelListQuerySource } from './readModelListRows'

export function queryTaskReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ObjectReadModelListQueryInput<'task'>,
): ObjectReadModelListQueryResult<'task'> {
  return queryObjectReadModelListRows(readModel, input, {
    kind: 'task',
    today: input.today,
    currentUserId: input.currentUserId,
  })
}
