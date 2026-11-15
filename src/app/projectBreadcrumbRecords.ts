import { isInboxProjectId } from '../domain/inboxProject'
import type { ObjectReferenceResolution, ParentAssignmentCheck } from '../domain/referenceResolution'
import { referenceDraftValueId } from '../domain/referenceDraft'
import { selfParentChain } from '../domain/selfParentTree'
import type { ProjectRecord } from '../domain/types'
import type { ReadModelView } from '../services/readModel/client/types'
import type { ReadModelListQuerySource } from './readModelListRows'
import { objectRecordForIdFromReadModel } from './readModelListRows'
import { projectMoveTargetReason } from './projectLocation'

export type ProjectBreadcrumbRecordSource = {
  readModel: ReadModelListQuerySource | null | undefined
  today?: string
}

export function completeProjectBreadcrumbRecords(
  projectId: string,
  records: readonly ProjectRecord[],
  source: ProjectBreadcrumbRecordSource,
): ProjectRecord[] {
  const byId = new Map<string, ProjectRecord>()
  for (const record of records) {
    if (record.id) byId.set(record.id, record)
  }
  const start = projectId.trim()
  const walked = selfParentChain(start, [...byId.values()], (record) => record.parentProjectId ?? '')
  // A chain already in memory is the answer (a drafted parent the index does not have yet).
  if (!walked.incomplete || !source.readModel) return walked.chain

  const recordFor = (id: string) => byId.get(id) ?? objectRecordForIdFromReadModel(source.readModel, {
    kind: 'project',
    id,
    ...(source.today ? { today: source.today } : {}),
  }) ?? undefined
  // One ancestor read for the whole chain. Until it has answered, keep the in-memory
  // prefix (and the linked project itself) rather than walking parent links one query at a time.
  const ancestors = source.readModel.read('objectAncestorIds', { kind: 'project', id: start })
  if (!ancestors) {
    if (walked.chain.length > 0) return walked.chain
    const linked = start ? recordFor(start) : undefined
    return linked?.id ? [linked] : []
  }
  const chain: ProjectRecord[] = []
  for (const id of [start, ...ancestors]) {
    if (chain.some((record) => record.id === id)) continue
    const record = recordFor(id)
    if (!record?.id) break
    chain.push(record)
  }
  return chain
}

/**
 * A project reference field's breadcrumb and labels: the linked project (the id the
 * draft holds, KIND-3; none while it holds unresolved text), its ancestor chain hydrated
 * from the read model, and labels that answer the chain first.
 */
export function projectBreadcrumbReference(draftValue: string, deps: ProjectBreadcrumbRecordSource & {
  references: ObjectReferenceResolution
}) {
  const linkedProjectId = referenceDraftValueId(draftValue, 'project')
  const records = completeProjectBreadcrumbRecords(linkedProjectId, [], deps)
  const resolver = deps.references.forKind('project', records.map((project) => ({ id: project.id, title: project.name })))
  return { linkedProjectId, records, resolver }
}

/**
 * Why a project parent picker row cannot be chosen. Empty when the move is allowed.
 * A missing ancestor list refuses the move as not ready (`projectMoveTargetReason`).
 */
export function projectParentOptionReason(input: {
  sourceId: string
  sourceLocked: boolean
  /** Empty string is top level. */
  targetId: string
  readModel: ReadModelView | null | undefined
  parentCheck: (parentId: string) => ParentAssignmentCheck
}): string {
  const targetId = input.targetId.trim()
  // The system Inbox stays a parent a project may choose. Other refusals still use the shared reason.
  if (isInboxProjectId(targetId)) return ''
  const record = targetId
    ? objectRecordForIdFromReadModel(input.readModel, { kind: 'project', id: targetId })
    : null
  const ancestors = targetId && input.readModel
    ? input.readModel.read('objectAncestorIds', { kind: 'project', id: targetId })
    : null
  return projectMoveTargetReason({
    sourceId: input.sourceId,
    targetId,
    sourceLocked: input.sourceLocked,
    targetLocked: Boolean(record?.system),
    parentCheck: targetId ? input.parentCheck(targetId) : 'ok',
    targetAncestorCount: !targetId ? 0 : ancestors ? ancestors.length : null,
  })
}
