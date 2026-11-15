import { useSyncExternalStore } from 'react'
import { createExternalStore } from '../domain/externalStore'

/**
 * A panel held open by its own late save (W6a). `saving` while the write is pending; `failed`
 * when this panel's own object did not save, with the reason and the two ways out the panel
 * header shows (`PanelSaveHoldNotice`): Retry saves and closes again, Close anyway leaves
 * without saving. Written only by `panelLifecycle`, keyed by panel id (APP-2).
 */
export type PanelSaveHold =
  | { status: 'saving' }
  | { status: 'failed'; reason: string; retry: () => void; closeAnyway: () => void }

const holds = createExternalStore<Readonly<Record<string, PanelSaveHold>>>({})

export function setPanelSaveHold(panelId: string, hold: PanelSaveHold | null) {
  holds.update((current) => {
    if (!hold && !current[panelId]) return current
    const { [panelId]: _dropped, ...rest } = current
    return hold ? { ...rest, [panelId]: hold } : rest
  })
}

export function panelSaveHold(panelId: string): PanelSaveHold | undefined {
  return holds.get()[panelId]
}

export function usePanelSaveHold(panelId: string): PanelSaveHold | undefined {
  return useSyncExternalStore(holds.subscribe, () => panelSaveHold(panelId))
}

/** Test seam. */
export function resetPanelSaveHoldsForTest() {
  holds.set({})
}
