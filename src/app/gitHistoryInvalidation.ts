import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { platformMethod } from '../platform/platformApi'

const gitHistoryInvalidatedEvent = 'poutineGitHistoryInvalidated'

export type GitHistoryInvalidationReason = 'git' | 'sync' | 'restore'

export type GitHistoryInvalidationDetail = {
  root: string
  reason: GitHistoryInvalidationReason
}

export function emitGitHistoryInvalidated(root: string, reason: GitHistoryInvalidationReason) {
  if (typeof window === 'undefined') return
  dispatchTypedEvent(gitHistoryInvalidatedEvent, window, {
    detail: { root, reason },
  })
}

export function subscribeGitHistoryInvalidated(callback: (detail: GitHistoryInvalidationDetail) => void) {
  if (typeof window === 'undefined') return () => undefined
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<GitHistoryInvalidationDetail>).detail
    if (!detail?.root || !detail.reason) return
    callback(detail)
  }
  window.addEventListener(gitHistoryInvalidatedEvent, listener)
  // Desktop: the vault's write queue in main commits every write (STORE-9) and tells each window.
  const stopCommitted = platformMethod('onVaultCommitted')?.((root) => callback({ root, reason: 'git' }))
  return () => {
    window.removeEventListener(gitHistoryInvalidatedEvent, listener)
    stopCommitted?.()
  }
}
