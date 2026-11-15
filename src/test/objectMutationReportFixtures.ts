import {
  makeEmptyObjectMutationReport,
  type ObjectMutationOperation,
  type ObjectMutationReport,
  type ObjectMutationSource,
} from '../app/objectMutationCoordinator'
import type { ObjectKind } from '../domain/types'

export function okObjectMutationReport(): ObjectMutationReport {
  return makeEmptyObjectMutationReport()
}

export function failedObjectMutationReport(options: {
  message: string
  kind: ObjectKind
  objectId: string
  source: ObjectMutationSource
  operation?: ObjectMutationOperation
  path?: string
  code?: string
}): ObjectMutationReport {
  const operation = options.operation ?? 'save'
  return makeEmptyObjectMutationReport([{
    id: 'mutation_1',
    generation: 1,
    kind: options.kind,
    objectId: options.objectId,
    operation,
    source: options.source,
    state: 'failed',
    path: options.path,
    error: {
      kind: options.kind,
      objectId: options.objectId,
      source: options.source,
      message: options.message,
      path: options.path,
      ...(options.code ? { code: options.code } : {}),
    },
  }])
}
