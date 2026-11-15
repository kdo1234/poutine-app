import { inlineTaskRecord, type InlineTaskCreateOptions, type InlineTaskScope } from '../domain/inlineTaskScope'
import { parseQuickAdd, withoutResolvedMentions } from '../domain/quickAddTokens'
import type { TaskRecord } from '../domain/types'
import type { ReadModelReader } from '../services/readModel/client/types'
import { throwIfMutationFailed, type ObjectMutationReport, type SaveManyRequest } from './objectMutationCoordinator'
import { resolveTypedMentions } from './personDirectory'
import { quickAddCreatedMutations } from './quickAddRecords'

export type InlineQuickAddTaskDeps = {
  readModel: ReadModelReader | null
  currentUserId: string
  createWorkspaceTask: (task: TaskRecord, options: { focus: false; notShownHere?: boolean }) => Promise<void>
  /** Saves the people and projects the "Create …" rows named, before the task that refers to them. */
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
}

/**
 * An add row's task (docs/quick-add-design.md). The row already cut the dates and urgency and
 * merged its picks into `scope`; an @name typed but not picked resolves once, here, as Promote
 * and Quick Entry do (KIND-3): one match is assigned and cut, none or several stay as text.
 */
export async function createInlineQuickAddTask(
  name: string,
  scope: InlineTaskScope,
  options: InlineTaskCreateOptions,
  deps: InlineQuickAddTaskDeps,
): Promise<void> {
  const mentions = parseQuickAdd(name, { ignore: options.ignoredTokens }).mentions
  const people = mentions.length > 0 ? await resolveTypedMentions(deps.readModel, mentions, { currentUserId: deps.currentUserId }) : []
  const resolvedNames: string[] = []
  const assignees = [...(scope.assignees ?? [])]
  mentions.forEach((mention, index) => {
    const person = people[index]
    if (!person?.id || person.ambiguousIds?.length) return
    resolvedNames.push(mention)
    if (!assignees.includes(person.id)) assignees.push(person.id)
  })
  const title = withoutResolvedMentions(name, resolvedNames) || name
  const task = inlineTaskRecord(title, assignees.length > 0 ? { ...scope, assignees } : scope)
  if (!task) return
  // A created person or project is saved first; if the task's save then fails, the record stays
  // (an extra record, never a lost one, STORE-4).
  if (options.created?.length) {
    throwIfMutationFailed(await deps.saveManyObjectMutations({ source: 'orchestrator', mutations: quickAddCreatedMutations(options.created) }))
  }
  await deps.createWorkspaceTask(task, { focus: false, ...(options.notShownHere ? { notShownHere: true } : {}) })
}
