import { createChangeSignal } from '../domain/externalStore'
import { useSyncExternalStore } from 'react'
import { reinstallProviderKeys } from '../services/apiKeys'

/**
 * The pending reinstall Keep/Remove prompt for provider keys left from a previous install. The welcome
 * panel and Settings both show it, so it is one window-wide store: answering on either surface closes
 * it on both, and an answer after the prompt is settled is ignored (the native side would refuse it as
 * notPending). Intentionally global; no other panel state lives here.
 */
export type ReinstallKeysPrompt = { prompt: boolean; accounts: string[] }

const none: ReinstallKeysPrompt = { prompt: false, accounts: [] }
let current: ReinstallKeysPrompt = none
let loading: Promise<void> | null = null
let loadedOnce = false
const changes = createChangeSignal()

function publish(next: ReinstallKeysPrompt) {
  current = next
  changes.notify()
}

/** Reads the pending prompt once; surfaces mounting later reuse the read. A failed read is thrown to every caller and retried by the next. */
export function loadReinstallKeysPrompt(): Promise<void> {
  if (loadedOnce) return Promise.resolve()
  loading ??= (async () => {
    try {
      const answer = await reinstallProviderKeys()
      loadedOnce = true
      if (answer.prompt || answer.accounts.length > 0) publish(answer)
    } finally {
      loading = null
    }
  })()
  return loading
}

/** Keeps (`[]`) or removes the listed accounts. Resolves false, without calling native, when no prompt is pending. */
export async function settleReinstallKeysPrompt(removing: string[]): Promise<boolean> {
  if (!current.prompt && current.accounts.length === 0) return false
  await reinstallProviderKeys({ removing })
  publish(none)
  return true
}

function subscribe(listener: () => void) {
  return changes.subscribe(listener)
}

export function useReinstallKeysPrompt(): ReinstallKeysPrompt {
  return useSyncExternalStore(subscribe, () => current)
}

/** Test seam. */
export function resetReinstallKeysPromptForTest() {
  current = none
  loading = null
  loadedOnce = false
}
