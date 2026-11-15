import { objectKindForId } from './objectKindConfig'
import type { TaskRecord, TaskStatus, WorkspaceObject } from './types'
import { mergeObjects } from './mergeHelpers'
import { compareCodePoints } from './compareCodePoints'
import { combinedRecord } from './kindRecordPolicies'

export type TaskMergeProvenance = {
  mergedAt: string
  survivorId: string
  mergedTaskIds: string[]
  conflictingSourceLinks?: string[]
}

export type MergeTasksInput = {
  tasks: TaskRecord[]
  allObjects: WorkspaceObject[]
  now: string
  /** Chosen survivor. The smallest id when this is absent or not in the set. */
  chosenId?: string
}

export type MergeTasksResult = {
  survivor: TaskRecord
  deletedTaskIds: string[]
  idRedirects: Record<string, string>
  updatedReferencingObjects: WorkspaceObject[]
  provenance: TaskMergeProvenance
  childTasksReparented: number
}

const knownTaskStatuses = ['new', 'open', 'done', 'skipped'] as const

export function mergeTasks({ tasks, allObjects, now, chosenId }: MergeTasksInput): MergeTasksResult {
  let conflictingSourceLinks: string[] = []
  const merged = mergeObjects('task', tasks, allObjects, now, {
    chosenId,
    compose: ({ survivorBase, ordered, deletedIds }) => {
      conflictingSourceLinks = detectConflictingSourceLinks(ordered)
      const deletedIdsSet = new Set(deletedIds)
      const allSelectedIds = new Set(tasks.map((task) => task.id))
      const mergedStatus = mergeTaskStatus(ordered)
      const completedAt = mergedStatus === 'done' ? latestNonEmpty(ordered.map((task) => task.completedAt)) : undefined
      const survivor: TaskRecord = {
        ...combinedRecord('task', survivorBase, ordered),
        name: mergeTaskNames(ordered) ?? survivorBase.name,
        pinned: ordered.some((task) => task.pinned),
        status: mergedStatus,
        parentTaskId: computeParentTaskId(ordered, deletedIdsSet, allSelectedIds),
      }
      if (completedAt) survivor.completedAt = completedAt
      else delete survivor.completedAt
      delete survivor.invalidFields
      applyRecurrence(survivor, ordered)
      applySourceChat(survivor, ordered)
      return survivor
    },
  })

  const childTasksReparented = merged.updatedReferencingObjects.filter(
    (object): object is TaskRecord => objectKindForId(object.id) === 'task' && (object as TaskRecord).parentTaskId === merged.survivor.id,
  ).length

  return {
    survivor: merged.survivor,
    deletedTaskIds: merged.deletedIds,
    idRedirects: merged.idRedirects,
    updatedReferencingObjects: merged.updatedReferencingObjects,
    provenance: {
      mergedAt: now,
      survivorId: merged.survivor.id,
      mergedTaskIds: merged.deletedIds,
      ...(conflictingSourceLinks.length > 0 ? { conflictingSourceLinks } : {}),
    },
    childTasksReparented,
  }
}

export function buildProvenanceNoteBody(provenance: TaskMergeProvenance): string {
  const lines = [
    'Task merge provenance',
    '',
    `- Merged on ${provenance.mergedAt}`,
    `- Survivor: ${provenance.survivorId}`,
    `- Merged tasks: ${provenance.mergedTaskIds.join(', ')}`,
  ]
  if (provenance.conflictingSourceLinks && provenance.conflictingSourceLinks.length > 0) {
    lines.push(`- Conflicting source links: ${provenance.conflictingSourceLinks.join(', ')}`)
  }
  return lines.join('\n')
}

function isKnownTaskStatus(status: string): status is TaskStatus {
  return (knownTaskStatuses as readonly string[]).includes(status)
}

/** Any open stays open. Otherwise the survivor's status. An unknown survivor status picks new, then skipped, then done. */
function mergeTaskStatus(ordered: readonly TaskRecord[]): TaskStatus {
  if (ordered.some((task) => task.status === 'open')) return 'open'
  const survivorStatus = ordered[0]?.status ?? 'new'
  if (isKnownTaskStatus(survivorStatus)) return survivorStatus
  for (const status of ['new', 'skipped', 'done'] as const) {
    if (ordered.some((task) => task.status === status)) return status
  }
  return 'new'
}

function computeParentTaskId(
  ordered: readonly TaskRecord[],
  deletedIdsSet: Set<string>,
  allSelectedIds: Set<string>,
): string | undefined {
  const survivor = ordered[0]
  if (!survivor) return undefined
  const survivorId = survivor.id
  const survivorParent = survivor.parentTaskId
  if (survivorParent && !deletedIdsSet.has(survivorParent) && survivorParent !== survivorId) {
    return survivorParent
  }
  for (const task of ordered) {
    const parent = task.parentTaskId
    if (!parent) continue
    if (deletedIdsSet.has(parent)) continue
    if (parent === survivorId) continue
    if (allSelectedIds.has(parent)) continue
    return parent
  }
  return undefined
}

function detectConflictingSourceLinks(ordered: readonly TaskRecord[]): string[] {
  const conflicts: string[] = []
  const check = (values: (string | undefined)[], label: string) => {
    const unique = new Set(values.filter(Boolean))
    if (unique.size > 1) conflicts.push(`${label}: ${Array.from(unique).join(', ')}`)
  }
  check(ordered.map((task) => task.transcriptId), 'transcriptId')
  check(ordered.map((task) => task.sourceId), 'sourceId')
  check(ordered.map((task) => task.sourcePaperId), 'sourcePaperId')
  check(ordered.map((task) => task.sourcePaperRowId), 'sourcePaperRowId')
  return conflicts
}

function latestNonEmpty(values: (string | undefined)[]): string | undefined {
  return values.filter((value): value is string => Boolean(value)).sort(compareCodePoints).at(-1)
}

function mergeTaskNames(tasks: readonly TaskRecord[]): string | undefined {
  const seen = new Set<string>()
  const parts: string[] = []
  for (const task of tasks) {
    const name = (task.name ?? '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    parts.push(name)
  }
  return parts.length > 0 ? parts.join('; ') : undefined
}

function setStringField(
  task: TaskRecord,
  key: 'recurrence' | 'recurrenceSourceId' | 'recurrenceSuccessorDate' | 'sourceChatId' | 'sourceChatMessageId' | 'sourcePaperId' | 'sourcePaperRowId',
  value: string | undefined,
) {
  if (value) task[key] = value
  else delete task[key]
}

/** Recurrence, its source, and the successor date stay one triple from the same task. */
function applyRecurrence(target: TaskRecord, ordered: readonly TaskRecord[]) {
  const source = ordered.find((task) => task.recurrence || task.recurrenceSourceId)
  if (!source) return
  setStringField(target, 'recurrence', source.recurrence)
  setStringField(target, 'recurrenceSourceId', source.recurrenceSourceId)
  setStringField(target, 'recurrenceSuccessorDate', source.recurrenceSuccessorDate)
}

/** A chat id and its message id stay one pair from the same task. */
function applySourceChat(target: TaskRecord, ordered: readonly TaskRecord[]) {
  const source = ordered.find((task) => task.sourceChatId || task.sourceChatMessageId)
  if (!source) return
  setStringField(target, 'sourceChatId', source.sourceChatId)
  setStringField(target, 'sourceChatMessageId', source.sourceChatMessageId)
}
