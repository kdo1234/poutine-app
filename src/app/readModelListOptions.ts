import { objectListReferenceOptionKinds, objectListReferenceOptionOutputKey, taskReadModelFilterOptionOutputConfigs } from '../domain/objectListConfig'
import { readModelListFilterOptions, readModelReferenceOptionsForKinds, type ReadModelListFilterOptionsSource } from './readModelListRows'

export type ReadModelListOptionOutputs = {
  taskListProjectOptions: string[]
  taskListAssigneeOptions: string[]
  listProjectOptions: string[]
  listPersonOptions: string[]
  listTaskOptions: string[]
  listTranscriptOptions: string[]
  /** Why the reference option lists above are not complete; empty when they are. */
  listOptionsError: string
}

type ReadModelListOptionSource = ReadModelListFilterOptionsSource | null | undefined

export function readModelListOptionOutputs(readModel: ReadModelListOptionSource): ReadModelListOptionOutputs {
  const taskFilterOptions = readModelListFilterOptions(readModel, 'task', {
    projectIds: [],
    assigneeIds: [],
  })
  const { options: listReferenceOptions, error: listOptionsError } = readModelReferenceOptionsForKinds(readModel, objectListReferenceOptionKinds)

  return {
    listOptionsError,
    ...Object.fromEntries([
    ...taskReadModelFilterOptionOutputConfigs.map((config) => [config.outputKey, taskFilterOptions[config.sourceKey]]),
    ...objectListReferenceOptionKinds.map((kind) => [objectListReferenceOptionOutputKey(kind), listReferenceOptions[kind]]),
    ]),
  } as ReadModelListOptionOutputs
}
