import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { isWorkspaceObjectContentPath } from '../services/vault'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { vaultEventTargetsVault, type MountedVaultIdentity } from '../domain/vaultEventRouting'
import type { VaultChangeEvent } from '../domain/types'
import { chatListChangedEvent, chatRemoteIdFromPath } from '../services/chatVault'
import { isRuntimeInternalVaultPath } from '../domain/runtimeInternalPaths'

/** Which part of a mounted vault's runtime a changed path refreshes. */
export type VaultChangeScope = 'objects' | 'chat' | 'settings' | 'ignore'

const vaultConfigPaths = new Set(['settings/settings.yaml', 'settings/official-task-extractor.toml'])

/**
 * Classify one queue/sync change for the vault at `root`. The renderer's own
 * writes (`local-ui`/`local-native`) are already applied and are ignored.
 */
export function classifyVaultChange(root: string, change: VaultChangeEvent): VaultChangeScope {
  // App-internal runtime files (diagnostics, index) are never vault content — and logging
  // a change to the diagnostics log would write it again.
  if (isRuntimeInternalVaultPath(change.relativePath)) return 'ignore'
  switch (change.source) {
  case 'local-ui':
  case 'local-native':
    return 'ignore'
  case 'unknown':
    recordRuntimeDiagnostic({
      category: 'vault',
      event: 'unknown_vault_change_source',
      details: { root, relativePath: change.relativePath ?? '', vaultEvent: change.event },
    })
    break
  case 'sync':
  case 'conflict-resolution':
  case 'restore':
  case 'import':
  case 'git':
  case 'external':
    break
  }
  const relativePath = change.relativePath?.replace(/^\/+/u, '') ?? ''
  if (!relativePath) return 'objects'
  if (isWorkspaceObjectContentPath(root, relativePath)) return 'objects'
  if (relativePath.startsWith('chat/')) return 'chat'
  if (vaultConfigPaths.has(relativePath)) return 'settings'
  return 'ignore'
}

/**
 * The changes of one `vault:changed` batch (reported for `changedRoot`) that belong
 * to `vault`, routed by the vault id each change is tagged with and then by the
 * canonical root. `mountedVaults` is the session's mounted set, primary first.
 */
export function vaultChangesForVault(
  changedRoot: string,
  changes: readonly VaultChangeEvent[],
  vault: MountedVaultIdentity,
  mountedVaults: readonly MountedVaultIdentity[] = [vault],
): VaultChangeEvent[] {
  return changes.filter((change) => vaultEventTargetsVault(
    { vaultId: change.vaultId, root: change.root || changedRoot },
    vault,
    mountedVaults,
  ))
}

/**
 * Chats → one list-changed event per chat id (a chat's metadata `.json` and messages `.jsonl` map to one id): a removed
 * metadata file is a delete, anything else an upsert. The chat list and an open chat's message window listen for it.
 */
export function dispatchChatChanges(changes: readonly VaultChangeEvent[]) {
  const chatActions = new Map<string, 'delete' | 'upsert'>()
  for (const change of changes) {
    const remoteId = chatRemoteIdFromPath(change.relativePath ?? '')
    if (!remoteId) continue
    if (change.event === 'unlink' && change.relativePath?.endsWith('.json')) chatActions.set(remoteId, 'delete')
    else if (!chatActions.has(remoteId)) chatActions.set(remoteId, 'upsert')
  }
  for (const [remoteId, action] of chatActions) {
    dispatchTypedEvent(chatListChangedEvent, window, { detail: { remoteId, action } })
  }
}
