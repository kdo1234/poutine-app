import { useCallback, useEffect, useState } from 'react'
import { subscribeGitHistoryInvalidated } from '../app/gitHistoryInvalidation'
import type { VaultChangeEvent } from '../domain/types'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { defaultGitHistoryPageLimit } from '../platform/gitPlatformTypes'
import { platformApi, corePlatformApi } from '../platform/platformApi'
import { errorMessageOr } from '../domain/errors.ts'
import { objectGitFailureMessage } from '../domain/objectHistoryRestore'

type GitHistoryStatus = 'idle' | 'loading' | 'ready' | 'loading-more' | 'error'

export type GitHistoryState = {
  status: GitHistoryStatus
  entries: VaultGitHistoryEntry[]
  error: string
  hasMore: boolean
  nextCursor?: string
  stale: boolean
}

export type OpenGitHistoryFile = (file: VaultGitHistoryEntry['changedFiles'][number], entry: VaultGitHistoryEntry) => void | Promise<void>

const historyStaleVaultChangeSources = new Set<VaultChangeEvent['source']>(['git', 'sync', 'restore'])

function historyChangeShouldMarkStale(vaultPath: string, changedRoot: string, change?: VaultChangeEvent | VaultChangeEvent[]) {
  if (changedRoot !== vaultPath) return false
  const changes = Array.isArray(change) ? change : change ? [change] : []
  return changes.some((item) => item.root === vaultPath && historyStaleVaultChangeSources.has(item.source))
}

async function readGitHistoryState(vaultPath: string): Promise<GitHistoryState> {
  const api = platformApi()
  if (!api?.gitHistory || vaultPath === noVaultSelectedLabel) {
    return {
      status: 'error',
      entries: [],
      error: vaultPath === noVaultSelectedLabel ? 'Choose a vault to view git history.' : 'Git history is not available in this app build.',
      hasMore: false,
      stale: false,
    }
  }
  let result: Awaited<ReturnType<NonNullable<typeof api.gitHistory>>>
  try {
    result = await api.gitHistory(vaultPath, { limit: defaultGitHistoryPageLimit })
  } catch (error) {
    return { status: 'error', entries: [], error: errorMessageOr(error, 'Unable to read git history.'), hasMore: false, stale: false }
  }
  if (!result.ok) return { status: 'error', entries: [], error: objectGitFailureMessage(result), hasMore: false, stale: false }
  return { status: 'ready', entries: result.entries, error: '', hasMore: result.hasMore, nextCursor: result.nextCursor, stale: false }
}

/**
 * The vault's git history. `ready`: the window opened the vault (desktop main serves a vault's
 * history only to a window that mounted it, SEC-1), so the first page loads once it is.
 */
export function useGitHistoryState(vaultPath: string, ready = true) {
  const [state, setState] = useState<GitHistoryState>({ status: 'idle', entries: [], error: '', hasMore: false, stale: false })
  const canLoad = typeof corePlatformApi()?.gitHistory === 'function' && vaultPath !== noVaultSelectedLabel

  const loadHistory = useCallback(async () => {
    setState((current) => ({ ...current, status: 'loading', error: '', stale: false }))
    setState(await readGitHistoryState(vaultPath))
  }, [vaultPath])

  const loadOlderHistory = useCallback(async () => {
    const api = platformApi()
    const cursor = state.nextCursor
    if (!api?.gitHistory || !cursor || !state.hasMore || vaultPath === noVaultSelectedLabel) return
    setState((current) => ({ ...current, status: 'loading-more', error: '' }))
    let result: Awaited<ReturnType<NonNullable<typeof api.gitHistory>>>
    try {
      result = await api.gitHistory(vaultPath, { limit: defaultGitHistoryPageLimit, cursor })
    } catch (error) {
      setState((current) => ({ ...current, status: 'error', error: errorMessageOr(error, 'Unable to read git history.') }))
      return
    }
    if (!result.ok) {
      setState((current) => ({ ...current, status: 'error', error: objectGitFailureMessage(result) }))
      return
    }
    setState((current) => ({
      ...current,
      status: 'ready',
      entries: [...current.entries, ...result.entries.filter((entry) => !current.entries.some((existing) => existing.revision === entry.revision))],
      error: '',
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
    }))
  }, [state.hasMore, state.nextCursor, vaultPath])

  useEffect(() => {
    if (!ready) return
    let disposed = false
    const loadInitialHistory = async () => {
      const nextState = await readGitHistoryState(vaultPath)
      if (!disposed) setState(nextState)
    }
    void loadInitialHistory()
    return () => { disposed = true }
  }, [ready, vaultPath])

  useEffect(() => {
    const api = platformApi()
    if (vaultPath === noVaultSelectedLabel) return
    const unsubscribers: Array<() => void> = []
    if (api?.onVaultChanged) unsubscribers.push(api.onVaultChanged((changedRoot, change) => {
      if (!historyChangeShouldMarkStale(vaultPath, changedRoot, change)) return
      setState((current) => current.status === 'loading' || current.status === 'loading-more'
        ? current
        : { ...current, stale: true })
    }))
    if (api?.onVaultReplaced) unsubscribers.push(api.onVaultReplaced((event) => {
      if (event.root !== vaultPath) return
      setState((current) => current.status === 'loading' || current.status === 'loading-more'
        ? current
        : { ...current, stale: true })
    }))
    unsubscribers.push(subscribeGitHistoryInvalidated((event) => {
      if (event.root !== vaultPath) return
      setState((current) => current.status === 'loading' || current.status === 'loading-more'
        ? current
        : { ...current, stale: true })
    }))
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe()
    }
  }, [vaultPath])

  return { state, canLoad, loadHistory, loadOlderHistory }
}

export function gitHistorySummaryLabel(state: GitHistoryState) {
  if (state.status === 'loading') return 'Loading history…'
  if (state.status === 'error') return 'History refresh failed'
  if (state.entries.length === 0) return 'No committed history yet.'
  const countLabel = `${state.entries.length} commit${state.entries.length === 1 ? '' : 's'}`
  return state.hasMore ? `Showing latest ${countLabel}` : `All ${countLabel} loaded`
}
