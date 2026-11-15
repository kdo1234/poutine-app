import { vi } from 'vitest'
import { createActionRegistry, type ActionRegistry } from '../app/actions/actionRegistry'
import { registerVaultActions } from '../app/actions/vaultActions'

/** The `vault.*` ids bound to spies on `actions` (a new registry when none is given): tests assert the id a caller runs, not a function prop. */
export function vaultActionSpies(actions: ActionRegistry = createActionRegistry({ notify: vi.fn() })) {
  const choose = vi.fn(async () => undefined)
  const openPath = vi.fn(async (_path: string, _options?: { knownVaultId?: string }) => undefined)
  const reload = vi.fn(async () => undefined)
  const reindex = vi.fn(async () => undefined)
  const givePrimaryOwnIdentity = vi.fn(async () => undefined)
  registerVaultActions(actions, { choose, openPath, reload, reindex, givePrimaryOwnIdentity })
  return { navActions: actions, choose, openPath, reload, reindex, givePrimaryOwnIdentity }
}
