import { createContext, useContext, useLayoutEffect } from 'react'
import { createReadModelClient } from '../../services/readModel/client/client'
import { createReadModelQueryCache, type ReadModelQueryCache } from '../../services/readModel/client/queryCache'
import type { ServiceVaultSource } from '../../services/readModel/client/servicePortTransport'
import { ReadModelUnavailableError, type ReadModelClient, type ReadModelReader, type ReadModelTransport } from '../../services/readModel/client/types'
import { vaultScopeIds, type VaultScope } from '../../services/readModel/vaultScope'

/**
 * The window's read model (READ-7): its one `ReadModelClient`, the query cache the hooks
 * read through (hooks.ts), and the primary vault's scope. React reads the index only through
 * the hooks; services that run outside render take `readModel.client` / a `ReadModelReader`.
 *
 * The transport is the window's into the device index (READ-6; one per page,
 * `deviceIndexTransport()`): the desktop's MessagePort into the index service, the iOS
 * `poutine-index:` scheme into the app's index owner, the test harnesses' port into the same
 * TypeScript service. The window holds and builds no index. `WorkspaceProvider` publishes the
 * primary vault, the app shell the other mounted vaults (`useMountedVaultReadModelSources`),
 * each with its own current user ("my tasks" in a session names each vault's own).
 */
export type ReadModelApi = {
  client: ReadModelClient
  cache: ReadModelQueryCache
  /** The primary vault's scope ('' while no vault is open: every read is unavailable). */
  primaryScope: string
  /** The client bound to the primary vault. */
  primary: ReadModelReader
}

/** A transport that serves the vaults the window names (the device index transport, test doubles). */
export type ReadModelSourcesTransport = ReadModelTransport & { setSources(sources: readonly ServiceVaultSource[]): void }

export type ReadModelHost = ReadModelApi & {
  transport: ReadModelSourcesTransport
  setPrimarySource: (source: ServiceVaultSource | null) => void
  setOtherSources: (sources: readonly ServiceVaultSource[]) => void
}

/** A platform without a device index: every read is unavailable (READ-5). */
const unavailableTransport: ReadModelSourcesTransport = {
  execute: (request) => Promise.reject(new ReadModelUnavailableError(vaultScopeIds(request.scope), 'This platform has no device index.')),
  subscribe: () => () => undefined,
  setSources: () => undefined,
}

export function createReadModelHost(primaryScope: string, transport: ReadModelSourcesTransport = unavailableTransport): ReadModelHost {
  const client = createReadModelClient(transport)
  const cache = createReadModelQueryCache(client)
  let primary: ServiceVaultSource | null = null
  let others: readonly ServiceVaultSource[] = []
  const publish = () => transport.setSources([...(primary ? [primary] : []), ...others.filter((source) => source.vaultId !== primary?.vaultId)])
  return {
    client,
    cache,
    transport,
    primaryScope,
    primary: client.reader(primaryScope),
    setPrimarySource(source) {
      primary = source
      publish()
    },
    setOtherSources(sources) {
      others = sources
      publish()
    },
  }
}

const detachedHost = createReadModelHost('')

export const ReadModelContext = createContext<ReadModelHost>(detachedHost)

/** The window's read model. Outside a provider: a detached one whose every read is unavailable. */
export function useReadModel(): ReadModelApi {
  return useContext(ReadModelContext)
}

/** Publishes the window's other mounted vaults (not the primary) to the read model, primary first in session order. */
export function useMountedVaultReadModelSources(sources: readonly ServiceVaultSource[]) {
  const host = useContext(ReadModelContext)
  useLayoutEffect(() => {
    if (host === detachedHost) return
    host.setOtherSources(sources)
  }, [host, sources])
  useLayoutEffect(() => () => {
    if (host !== detachedHost) host.setOtherSources([])
  }, [host])
}

/**
 * A session scope over mounted vaults (primary first): the primary's own scope while fewer
 * than two vaults are served (one-vault reads stay plain, untagged), else every served vault —
 * reads then cover them all (one SQL query on the device index) and tag rows with their vault.
 */
export function readModelSessionScope(primaryScope: string, vaultIds: readonly string[]): VaultScope {
  return vaultIds.length < 2 ? primaryScope : [...vaultIds]
}
