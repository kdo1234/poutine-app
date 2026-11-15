import { queryObjectReadModelListRows, type ObjectReadModelListQueryInput, type ObjectReadModelListQueryResult, type ReadModelListQuerySource } from './readModelListRows'

export function queryTranscriptReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: ObjectReadModelListQueryInput<'transcript'>,
): ObjectReadModelListQueryResult<'transcript'> {
  return queryObjectReadModelListRows(readModel, input, {
    kind: 'transcript',
    today: input.today,
  })
}
