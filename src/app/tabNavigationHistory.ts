import { boundedCache, type BoundedCache } from '../domain/boundedCache'
import type { WorkspacePanel } from './types'

/** A panel a tab can navigate to: every kind except a section list, which opens through its own section opener. */
export type NavigablePanel = Exclude<WorkspacePanel, { type: 'list' }>

export const closedTabLimit = 25
const tabHistoryTabLimit = 64
export const scrollMemoryLimit = 200

/** One tab's back and forward stacks (nearest entry last in `back`, first in `forward`). */
interface TabHistory {
  back: readonly NavigablePanel[]
  forward: readonly NavigablePanel[]
}

function isNavigablePanel(panel: WorkspacePanel): panel is NavigablePanel {
  return panel.type !== 'list' && panel.type !== 'welcome'
}

/**
 * Per-tab navigation state (F12), one instance per window and keyed by the tab's current panel id,
 * so no panel reads another's history: back and forward stacks, the closed-tab stack that
 * Cmd-Shift-T pops, and nothing else. A replace-in-place open pushes the panel it leaves onto the
 * new panel's back stack; going back or forward moves the current panel across the stacks.
 */
export interface TabNavigationStore {
  /** A tab's panel was replaced in place by `next`: `leaving` becomes its back entry and forward clears. */
  recordReplace(leaving: WorkspacePanel, nextId: string): void
  /** The panel `direction` of `current` in its tab, or undefined. Moves the stacks, so the caller then opens it in place. */
  step(direction: 'back' | 'forward', current: WorkspacePanel): NavigablePanel | undefined
  canStep(direction: 'back' | 'forward', currentId: string): boolean
  /** A closed panel goes on the closed-tab stack. */
  recordClosed(panels: readonly WorkspacePanel[]): void
  /** The most recently closed panel not in `openIds`, removed from the stack. */
  popClosed(openIds: ReadonlySet<string>): NavigablePanel | undefined
  forget(panelId: string): void
}

export function makeTabNavigationStore(): TabNavigationStore {
  const histories: BoundedCache<string, TabHistory> = boundedCache(tabHistoryTabLimit)
  let closed: NavigablePanel[] = []
  return {
    recordReplace(leaving, nextId) {
      if (!isNavigablePanel(leaving) || leaving.id === nextId) return
      const previous = histories.get(leaving.id)
      histories.invalidate(leaving.id)
      histories.set(nextId, { back: [...(previous?.back ?? []), leaving].slice(-closedTabLimit), forward: [] })
    },
    step(direction, current) {
      const history = histories.get(current.id)
      const source = direction === 'back' ? history?.back : history?.forward
      const target = source?.[direction === 'back' ? source.length - 1 : 0]
      if (!history || !target || !isNavigablePanel(current)) return undefined
      histories.invalidate(current.id)
      histories.set(target.id, direction === 'back'
        ? { back: history.back.slice(0, -1), forward: [current, ...history.forward] }
        : { back: [...history.back, current], forward: history.forward.slice(1) })
      return target
    },
    canStep(direction, currentId) {
      const history = histories.get(currentId)
      return (direction === 'back' ? history?.back.length : history?.forward.length) ? true : false
    },
    recordClosed(panels) {
      const added = panels.filter(isNavigablePanel)
      if (added.length === 0) return
      const ids = new Set(added.map((panel) => panel.id))
      closed = [...closed.filter((panel) => !ids.has(panel.id)), ...added].slice(-closedTabLimit)
    },
    popClosed(openIds) {
      for (let index = closed.length - 1; index >= 0; index -= 1) {
        const panel = closed[index]
        if (!panel || openIds.has(panel.id)) continue
        closed = closed.filter((_, i) => i !== index)
        return panel
      }
      return undefined
    },
    forget: (panelId) => { histories.invalidate(panelId) },
  }
}
