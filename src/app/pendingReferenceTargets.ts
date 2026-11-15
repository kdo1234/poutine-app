/**
 * Pending reference targets, keyed by panel id (APP-2: panels own their
 * state). A reference field that offers "Add project …" opens a draft panel
 * for the new object and leaves a target under that draft panel's id; when
 * that panel's object is saved, its id is written into the requesting
 * field. Keyed this way, two panels creating referenced objects at the same
 * time never overwrite each other's target, and saving some other object of
 * the same kind fills nothing.
 */

export type PendingTargetStore<T> = {
  /** The target waiting on the draft panel `panelId`. */
  get: (panelId: string) => T | null
  set: (panelId: string, target: T | null) => void
  /** Removes and returns the target waiting on the first of `panelIds` that has one. */
  take: (panelIds: readonly string[]) => T | null
  /** Forgets the target waiting on a closed panel, and every target `requestedBy` matches. */
  discard: (panelId: string, requestedBy?: (target: T) => boolean) => void
}

export function createPendingTargetStore<T>(onSet?: (panelId: string, previous: T | null, next: T | null) => void): PendingTargetStore<T> {
  const targets = new Map<string, T>()
  const set = (panelId: string, target: T | null) => {
    const previous = targets.get(panelId) ?? null
    if (target) targets.set(panelId, target)
    else targets.delete(panelId)
    onSet?.(panelId, previous, target)
  }
  return {
    get: (panelId) => targets.get(panelId) ?? null,
    set,
    take: (panelIds) => {
      for (const panelId of panelIds) {
        const target = targets.get(panelId)
        if (target) {
          set(panelId, null)
          return target
        }
      }
      return null
    },
    discard: (panelId, requestedBy) => {
      if (targets.has(panelId)) set(panelId, null)
      if (!requestedBy) return
      for (const [key, target] of [...targets]) if (requestedBy(target)) set(key, null)
    },
  }
}

/** The draft panel id a reference field's "Add …" opens: `kind:id`, or the blank new-person panel. */
export function createdReferencePanelId(kind: string, createdId: unknown): string {
  return typeof createdId === 'string' && createdId ? `${kind}:${createdId}` : ''
}
