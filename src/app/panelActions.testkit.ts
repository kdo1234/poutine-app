import { vi } from 'vitest'
import { createActionRegistry } from './actions/actionRegistry'
import { registerPanelLifecycleActions } from './panelLifecycle'

/** A registry with the panel lifecycle ids bound to spies: tests assert the id a caller runs, not a function prop. */
export function panelActionSpies() {
  const close = vi.fn<(id: string) => void>()
  const focus = vi.fn<(id: string) => void>()
  const navActions = createActionRegistry()
  registerPanelLifecycleActions(navActions, { close: ([id]) => close(id ?? ''), focus, replace: vi.fn(), expand: vi.fn() })
  return { navActions, close, focus }
}

/** A registry whose `panel.close-many` id is a spy: tests assert the ids a caller closes, not a function prop. */
export function closeManySpy() {
  const closeMany = vi.fn<(ids: string[]) => void>()
  const navActions = createActionRegistry()
  registerPanelLifecycleActions(navActions, { close: (ids) => closeMany(ids), focus: vi.fn(), replace: vi.fn(), expand: vi.fn() })
  return { navActions, closeMany }
}
