/**
 * MountedVaultRuntime (multi-vault runtime, docs/multi-vault-session-design.md).
 *
 * Everything that used to be "the vault singleton" — records, SQLite read
 * model, write coordinator, settings, errors — lives in one runtime
 * record per mounted vault, keyed by durable vaultId. The mounted-vault
 * session (mountedVaultSession.ts) is the single owner of the map; the primary
 * vault's React boot publishes into it, every other mounted vault boots its own
 * runtime there and writes only to it.
 */
import type { MountedVaultIdentity } from '../domain/vaultEventRouting'
import type { VaultWriteCoordinator } from '../services/vaultWriteCoordinator'
import type { VaultSettings } from '../services/vaultSettings'
import type { ServiceVaultSource } from '../services/readModel/client/servicePortTransport'
import type { VaultRecordsCoreApi } from './contexts/VaultRecordsContextTypes'

/** The records slice every runtime carries (the primary's full core API satisfies it). */
export type MountedVaultRecords = Pick<VaultRecordsCoreApi, 'workspaceObjects' | 'persistedObjectIds' | 'isWorkspaceObjectPersisted'>

/** One problem of one mounted vault, keyed by what raised it (never cleared by another source). */
export type MountedVaultError = { source: string; path: string; message: string }

export interface MountedVaultRuntime {
  vaultId: string
  path: string
  /** In-memory workspace records slice for this vault. */
  records: MountedVaultRecords
  /** Serializes object writes + scoped read-model updates for this vault (refuses other roots). */
  writeCoordinator: VaultWriteCoordinator
  /** Vault settings as last loaded; null while booting (primary: owned by the React boot). */
  settings?: VaultSettings | null
  errors?: readonly MountedVaultError[]
  status?: 'booting' | 'ready'
}

export type MountVaultOptions = {
  /** The folder is a known copy: give it its own durable identity, then mount it. */
  newIdentityForCopy?: boolean
}

/** The owner of the mounted-vault map. The session module builds it; this API carries it. */
export interface MountedVaultSession {
  getSnapshot: () => MountedVaultRuntimesApi
  subscribe: (listener: () => void) => () => void
  runtime: (vaultId: string) => MountedVaultRuntime | null
  /** The mounted set, primary first — what events are routed against. */
  mountedVaults: () => MountedVaultIdentity[]
  /** The React boot's primary runtime (null while no vault is open). */
  publishPrimary: (runtime: MountedVaultRuntime | null) => void
  /** Mount another vault; resolves with its runtime once booted. Idempotent per vault. Rejects a copied vault with CopiedVaultError. */
  mount: (path: string, options?: MountVaultOptions) => Promise<MountedVaultRuntime>
  unmount: (vaultId: string) => Promise<void>
  dispose: () => Promise<void>
}

export interface MountedVaultRuntimesApi {
  /** Ordered mounted vaults keyed by vaultId; the primary first, then mount order. */
  runtimes: ReadonlyMap<string, MountedVaultRuntime>
  /** The vault that receives creations without an explicit vault (D1). */
  primaryVaultId: string
  /** The owner of the map: mount/unmount other vaults through it (absent in plain test values). */
  session?: MountedVaultSession
}

/** A one-vault session value (tests, and the React tree before the session store exists). */
export function singleVaultRuntimesValue(runtime: MountedVaultRuntime): MountedVaultRuntimesApi {
  return {
    runtimes: new Map([[runtime.vaultId, runtime]]),
    primaryVaultId: runtime.vaultId,
  }
}

export function primaryVaultRuntime(api: MountedVaultRuntimesApi): MountedVaultRuntime | null {
  return api.runtimes.get(api.primaryVaultId) ?? null
}

/**
 * Whether the read model serves the runtime's vault: once it finished booting (the device
 * index owner holds it, READ-6).
 */
export function runtimeServed(runtime: Pick<MountedVaultRuntime, 'status'> | undefined): boolean {
  return Boolean(runtime) && runtime?.status !== 'booting'
}

/**
 * The vaults the window's read-model client serves (READ-7), primary first, with the vault's
 * own current user when its settings name one: every mounted vault that finished booting.
 */
export function readModelSourcesFor(api: MountedVaultRuntimesApi): ServiceVaultSource[] {
  const sources: ServiceVaultSource[] = []
  for (const runtime of api.runtimes.values()) {
    if (!runtimeServed(runtime)) continue
    sources.push({ vaultId: runtime.vaultId, ...(runtime.settings?.currentUserId ? { currentUserId: runtime.settings.currentUserId } : {}) })
  }
  return sources
}
