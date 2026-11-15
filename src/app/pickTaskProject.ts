import { vaultPathForObject } from '../domain/objectSchemas'
import { withoutProjectTokens } from '../domain/quickAddTokens'
import type { TaskRecord, WorkspaceObject } from '../domain/types'
import { saveObjectRequest, throwIfMutationFailed, type ObjectMutationReport, type SaveObjectRequest } from './objectMutationCoordinator'
import { nowDate } from '../domain/dateKeys'

/**
 * A task's `^name` picked (the row's "Pick project" pill, docs/quick-add-design.md unit 7): the
 * task moves to the picked project (its id, KIND-3) and `^name` leaves its title. The task is
 * loaded fresh, so the save is decided from the file (READ-3).
 */
export async function pickTaskProject(
  taskId: string,
  projectId: string,
  token: string,
  deps: {
    resolve: (id: string) => Promise<WorkspaceObject | null>
    saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  },
): Promise<void> {
  const task = await deps.resolve(taskId) as TaskRecord | null
  if (!task) return
  const name = withoutProjectTokens(task.name, [token]) || task.name
  const saved: TaskRecord = { ...task, name, projectId, updatedAt: nowDate().toISOString() }
  throwIfMutationFailed(await deps.saveObjectMutation(saveObjectRequest('task', saved, task, 'orchestrator', vaultPathForObject('task', taskId))))
}
