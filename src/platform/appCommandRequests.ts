import type { PoutineAppCommand, PoutineAppCommandId } from './appCommandTypes'
import { dispatchTypedEvent } from './dispatchTypedEvent'

/**
 * Renderer-side route from a panel into `runAppCommand` (N1: the note editor's
 * bottom toolbar runs `new.note` and the quick-capture entry point
 * `quickEntry.open`). Panels have no `runAppCommand` in their contexts; the app
 * shell subscribes once (useAppShellSideEffects) next to the desktop
 * `window.poutine.onAppCommand` channel.
 */
const eventName = 'poutine:app-command-request'

export function requestAppCommand(command: PoutineAppCommandId | PoutineAppCommand): void {
  const payload: PoutineAppCommand = typeof command === 'string' ? { id: command } : command
  dispatchTypedEvent(eventName, window, { detail: payload })
}

export function subscribeAppCommandRequests(run: (command: PoutineAppCommand) => void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<PoutineAppCommand>).detail
    if (detail?.id) run(detail)
  }
  window.addEventListener(eventName, listener)
  return () => window.removeEventListener(eventName, listener)
}
