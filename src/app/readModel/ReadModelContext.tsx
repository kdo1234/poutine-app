import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { deviceIndexTransport } from '../../services/deviceIndexService'
import { type ReadModelSourcesTransport, type ReadModelHost, createReadModelHost, ReadModelContext } from './useReadModel'

/** Owns the window's read-model client. `primaryVaultId`: the vault the window opened. */
export function ReadModelProvider({ primaryVaultId, transport, children }: {
  primaryVaultId: string
  /** Tests: a transport of their own (defaults to the platform's device index transport). */
  transport?: ReadModelSourcesTransport
  children: ReactNode
}) {
  // One client, cache and transport per window; a vault switch only re-scopes the primary.
  const [host] = useState(() => createReadModelHost(primaryVaultId, transport ?? deviceIndexTransport() ?? undefined))
  const api = useMemo(() => (host.primaryScope === primaryVaultId ? host : rescoped(host, primaryVaultId)), [host, primaryVaultId])
  useLayoutEffect(() => {
    host.setPrimarySource(primaryVaultId ? { vaultId: primaryVaultId } : null)
  }, [host, primaryVaultId])
  // Unmounted (or StrictMode's simulated unmount): serve no vault; a remount publishes it again.
  useLayoutEffect(() => () => host.setPrimarySource(null), [host])
  return <ReadModelContext.Provider value={api}>{children}</ReadModelContext.Provider>
}

/** The same client, cache and sources with another primary scope (a vault switch keeps the window's client). */
function rescoped(host: ReadModelHost, primaryScope: string): ReadModelHost {
  return { ...host, primaryScope, primary: host.client.reader(primaryScope) }
}
