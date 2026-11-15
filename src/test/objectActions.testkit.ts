import { vi } from 'vitest'
import type { DeleteOutcome } from '../app/objectRemove'
import { createActionRegistry } from '../app/actions/actionRegistry'
import { registerObjectActions } from '../app/actions/objectActions'

/** A registry with the `object.*` ids bound to spies: tests assert the id a caller runs, not a function prop. */
export function objectActionSpies(options: { deleteOutcome?: DeleteOutcome; deleteBinding?: boolean } = {}) {
  const open = vi.fn()
  const deleteRun = vi.fn()
  const deleteBinding = vi.fn((_kind: string, _id: string) => options.deleteBinding === false ? null : { run: deleteRun })
  const deleteNow = vi.fn((_kind: string, _id: string): Promise<DeleteOutcome> => Promise.resolve(options.deleteOutcome ?? 'deleted'))
  const undoDelete = vi.fn(() => Promise.resolve())
  const markTaskDone = vi.fn((_id: string) => Promise.resolve())
  const notify = vi.fn()
  const navActions = createActionRegistry({ notify })
  registerObjectActions(navActions, { open, deleteBinding, deleteNow, undoDelete, markTaskDone })
  return { navActions, open, deleteRun, deleteBinding, deleteNow, undoDelete, markTaskDone, notify }
}
