import { backoffDelayMs, type BackoffPolicy } from '../domain/backoff'
import { beginVaultActivity, endVaultActivity } from '../services/vaultActivity'

/** While a refresh must wait (an edit in progress), it is tried again every 250 ms, for as long as it takes. */
const deferredVaultRefreshRetry: BackoffPolicy = { retries: Number.POSITIVE_INFINITY, baseMs: 250, growth: 'constant' }

export interface DeferredVaultRefreshSchedulerOptions {
  setTimeout: typeof window.setTimeout
  clearTimeout: typeof window.clearTimeout
  shouldDefer: () => boolean
  flush: () => void | Promise<void>
  refreshDelayMs?: number
  retry?: BackoffPolicy
}

export interface DeferredVaultRefreshScheduler {
  schedule: () => void
  cancel: () => void
}

export function createDeferredVaultRefreshScheduler({
  setTimeout,
  clearTimeout,
  shouldDefer,
  flush,
  refreshDelayMs = 80,
  retry = deferredVaultRefreshRetry,
}: DeferredVaultRefreshSchedulerOptions): DeferredVaultRefreshScheduler {
  let timer: number | undefined
  let held = false

  const hold = () => {
    if (held) return
    held = true
    beginVaultActivity()
  }
  const release = () => {
    if (!held) return
    held = false
    endVaultActivity()
  }
  const clearTimer = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  const scheduleAfter = (delayMs: number) => {
    clearTimer()
    hold()
    timer = setTimeout(() => {
      timer = undefined
      if (shouldDefer()) {
        scheduleAfter(backoffDelayMs(retry, 0))
        return
      }
      // A flush that writes schedules the next refresh before it returns. Stay busy
      // while that timer is pending; release only when no timer replaced this one.
      const pendingFlush = flush()
      const afterFlush = () => { if (timer === undefined) release() }
      if (pendingFlush && typeof pendingFlush.then === 'function') void pendingFlush.finally(afterFlush)
      else afterFlush()
    }, delayMs)
  }

  return {
    schedule: () => scheduleAfter(refreshDelayMs),
    cancel: () => {
      clearTimer()
      release()
    },
  }
}
