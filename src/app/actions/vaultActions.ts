import { VaultSwitchRefusedError } from '../vaultSwitchGuard'
import { type ActionRegistry, type ActionTarget } from './actionRegistry'

export interface VaultActionHandlers {
  /** `vault.choose`: the folder picker, then the switch. */
  choose: () => Promise<void> | void
  /** `vault.open-path`: switches to the vault at a path (`knownVaultId` when it is already mounted). */
  openPath: (path: string, options?: { knownVaultId?: string }) => Promise<void> | void
  /** `vault.reload`: flushes unsaved edits and reloads the vault from disk. */
  reload: () => Promise<void>
  /** `vault.reindex`: rebuilds the read model by hand. */
  reindex: () => Promise<void> | void
  /** `vault.give-primary-identity`: stamps the primary vault with its own identity before a mount moves. */
  givePrimaryOwnIdentity: () => Promise<void> | void
}

/** What a vault switch came to: `done` is false when it was refused or failed (a failure already notified once). */
export interface VaultSwitchResult {
  done: boolean
  /** Set when the switch refused to keep edits it could not save (STORE-4): told to the user, not thrown. */
  refusal?: string
}

const noTarget: ActionTarget = { kind: 'none' }

/** Runs a switch handler; a `VaultSwitchRefusedError` becomes a value so the caller can tell it. */
async function switchOutcome(run: () => Promise<void> | void) {
  try {
    await run()
  } catch (error) {
    if (!(error instanceof VaultSwitchRefusedError)) throw error
    return { value: { done: false, refusal: error.message } satisfies VaultSwitchResult }
  }
  return { value: { done: true } satisfies VaultSwitchResult }
}

/** Registers the one owner of every `vault.*` id (UI-2). Each acts on the window's own vault (APP-5). */
export function registerVaultActions(actions: ActionRegistry, handlers: VaultActionHandlers): void {
  actions.register('vault.choose', () => switchOutcome(() => handlers.choose()))
  actions.register('vault.open-path', (_target, args) => {
    const { path, knownVaultId } = args as { path: string; knownVaultId?: string }
    return switchOutcome(() => handlers.openPath(path, knownVaultId ? { knownVaultId } : undefined))
  })
  actions.register('vault.reload', async () => { await handlers.reload() })
  actions.register('vault.reindex', async () => { await handlers.reindex() })
  actions.register('vault.give-primary-identity', async () => { await handlers.givePrimaryOwnIdentity() })
}

async function switchResult(run: Promise<{ status: string; value?: unknown }>): Promise<VaultSwitchResult> {
  const outcome = await run
  return outcome.status === 'ran' ? outcome.value as VaultSwitchResult : { done: false }
}

/** Opens the vault folder picker through `vault.choose`. */
export function chooseVaultAction(actions: ActionRegistry): Promise<VaultSwitchResult> {
  return switchResult(actions.run('vault.choose', noTarget))
}

/** Switches to the vault at `path` through `vault.open-path`. */
export function openVaultPathAction(actions: ActionRegistry, path: string, options: { knownVaultId?: string } = {}): Promise<VaultSwitchResult> {
  return switchResult(actions.run('vault.open-path', noTarget, { path, ...options }))
}

/** Reloads the vault from disk through `vault.reload`. A failure notifies once (UI-4). */
export async function reloadVaultAction(actions: ActionRegistry): Promise<void> {
  await actions.run('vault.reload', noTarget)
}

/** Rebuilds the index through `vault.reindex`. A failure notifies once (UI-4). */
export async function reindexVaultAction(actions: ActionRegistry): Promise<void> {
  await actions.run('vault.reindex', noTarget)
}

/** Gives the primary vault its own identity through `vault.give-primary-identity`. */
export async function givePrimaryOwnIdentityAction(actions: ActionRegistry): Promise<void> {
  await actions.run('vault.give-primary-identity', noTarget)
}
