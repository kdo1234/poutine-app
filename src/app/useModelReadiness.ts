import { useCallback, useEffect, useMemo, useState } from 'react'
import { componentReadinessReason } from '../domain/modelPickerRows'
import { deepEqual } from '../domain/deepEqual'
import { remoteModelReadinessError } from '../domain/modelAvailability'
import { ollamaRunningState, type ComponentStatus } from '../domain/componentStatus'
import type { ComponentsPaneStatus } from '../platform/componentPlatformTypes'
import type { ModelConfig } from '../domain/types'
import { platformApi } from '../platform/platformApi'
import { apiKeyStatus } from '../services/apiKeys'
import { appleFoundationModelsUnavailableReason } from '../services/appleFoundationModelsChatProvider'
import { subscribeEngineRegistry } from '../services/engines/engineRegistry'
import { paneComponentStatuses } from './componentRowModel'

/** The component statuses outside Settings → Components (the pane has its own read): main's part, re-read on `components:changed`. Empty without the desktop bridge. */
function useComponentStatuses(ollamaInventory: { loadError?: string; checkedAt: string } | null = null): ComponentStatus[] {
  const [pane, setPane] = useState<ComponentsPaneStatus | null>(null)
  useEffect(() => {
    const bridge = platformApi()
    if (!bridge?.componentsPaneStatus) return undefined
    let disposed = false
    const read = () => {
      void (async () => {
        try {
          const status = await bridge.componentsPaneStatus?.()
          if (!disposed && status) setPane(status)
        } catch {
          // best-effort: a failed read keeps the last statuses and the pane reports its own errors
        }
      })()
    }
    read()
    const unsubscribe = bridge.onComponentsChanged?.(read)
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [])
  // The same merge the pane makes (ComponentsSettings): main's part with Ollama's reachability over it.
  return useMemo(() => {
    if (!pane) return []
    const ollama = ollamaRunningState(ollamaInventory)
    return paneComponentStatuses(pane, ollama ? { ollama } : {})
  }, [pane, ollamaInventory])
}

/** The `apple-fm` engine's reason it cannot run ('' when ready), re-read on mount, on window focus and when the engine registry changes. */
function useAppleFoundationModelsReason(): string {
  const [reason, setReason] = useState('')
  useEffect(() => {
    let disposed = false
    const read = () => {
      void (async () => {
        try {
          const next = await appleFoundationModelsUnavailableReason()
          if (!disposed) setReason(next)
        } catch {
          // best-effort: an availability read that fails keeps the last reason; the send reports its own error
        }
      })()
    }
    read()
    window.addEventListener('focus', read)
    const unsubscribe = subscribeEngineRegistry(read)
    return () => {
      disposed = true
      window.removeEventListener('focus', read)
      unsubscribe()
    }
  }, [])
  return reason
}

type ProviderKeyStatus = Awaited<ReturnType<typeof apiKeyStatus>>

/**
 * Why a model cannot run right now, as the setup step, or '' when it can: the shell's availability
 * error (Ollama, MLX, paired Mac), then the remote one (API key saved, coding agent present), then a
 * component that is not set up. The key presence is read on mount and on window focus (a key added
 * in Settings is seen when the user comes back).
 */
export function useModelReadinessReason(availabilityError: (model: ModelConfig) => string, ollamaInventory: { loadError?: string; checkedAt: string } | null = null): (model: ModelConfig) => string {
  const [providerKeys, setProviderKeys] = useState<ProviderKeyStatus>({})
  const statuses = useComponentStatuses(ollamaInventory)
  const appleFmReason = useAppleFoundationModelsReason()
  useEffect(() => {
    let disposed = false
    const read = () => {
      void (async () => {
        try {
          const keys = await apiKeyStatus()
          // Every window focus re-reads; the same answer keeps the old object, so the shell does not re-render for it.
          if (!disposed) setProviderKeys((previous) => (deepEqual(previous, keys) ? previous : keys))
        } catch {
          // best-effort: unknown key presence does not block a send
        }
      })()
    }
    read()
    window.addEventListener('focus', read)
    return () => {
      disposed = true
      window.removeEventListener('focus', read)
    }
  }, [])
  return useCallback((model: ModelConfig) => {
    const api = platformApi()
    const component = componentReadinessReason(model, statuses)
    // Ollama's reachability is the component status the Components pane shows, so it comes before the shell's inventory error.
    if (model.provider === 'ollama' && component) return component
    if (model.provider === 'apple-fm') return appleFmReason
    return availabilityError(model)
      || remoteModelReadinessError(model, { providerKeys, codingAgentsAvailable: !api || Boolean(api.codingAgentStart && api.onCodingAgentEvent) })
      || component
  }, [availabilityError, providerKeys, statuses, appleFmReason])
}
