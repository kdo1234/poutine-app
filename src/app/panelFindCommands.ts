/**
 * Edit ▸ Find (SM8): the find commands and the window's one find runner. The keyboard
 * provider (src/app/contexts/KeyboardShortcutsContext.tsx) owns the panel find state and
 * registers the runner; the window keydown path and the app command runner (the menu, a
 * key forwarded from a browser panel) both reach find through it.
 */
import type { PoutineAppCommandId } from '../platform/appCommandTypes'

const panelFindCommandIds = ['find.open', 'find.next', 'find.previous', 'find.useSelection'] as const satisfies readonly PoutineAppCommandId[]

export type PanelFindCommandId = typeof panelFindCommandIds[number]

export function isPanelFindCommandId(id: string): id is PanelFindCommandId {
  return (panelFindCommandIds as readonly string[]).includes(id)
}

/** Runs a find command. False when it had nothing to do (Find Next with no query), so the key goes on. */
/** `panelId`: the panel to find in when it is not the focused one (a browser panel's page has focus outside the renderer). */
export type PanelFindRunner = (id: PanelFindCommandId, panelId?: string) => boolean

let windowRunner: PanelFindRunner | null = null

/** One runner per window (the keyboard provider). Returns the unregister function. */
export function registerPanelFindRunner(runner: PanelFindRunner): () => void {
  windowRunner = runner
  return () => {
    if (windowRunner === runner) windowRunner = null
  }
}

export function runPanelFindCommand(id: PanelFindCommandId, panelId?: string): boolean {
  return windowRunner?.(id, panelId) ?? false
}
