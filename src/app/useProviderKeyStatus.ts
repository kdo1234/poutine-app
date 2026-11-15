import { useEffect, useState } from 'react'
import { apiKeyStatus, subscribeApiKeyChanges } from '../services/apiKeys'
import type { ProviderKind } from '../domain/types'

/** Which providers have a key saved on this device (presence only, never a key), read when the
 *  panel mounts and again when a key is saved or deleted or the window regains focus; null until it answers or where keys can't be stored. */
export function useProviderKeyStatus(): Partial<Record<ProviderKind, boolean>> | null {
  const [status, setStatus] = useState<Partial<Record<ProviderKind, boolean>> | null>(null)
  useEffect(() => {
    let disposed = false
    const read = () => {
      void (async () => {
        const pending = apiKeyStatus()
        let next: Awaited<typeof pending>
        try {
          next = await pending
        } catch {
          // best-effort: unknown key presence stays unknown until a later read
          return
        }
        if (!disposed) setStatus(next)
      })()
    }
    read()
    window.addEventListener('focus', read)
    const unsubscribe = subscribeApiKeyChanges(read)
    return () => {
      disposed = true
      window.removeEventListener('focus', read)
      unsubscribe()
    }
  }, [])
  return status
}
