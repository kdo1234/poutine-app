/**
 * index-service:* IPC. A window's port into the device index, and the copied-vault answer.
 */
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type { IpcRegistrar, IpcResult } from '../src/platform/ipcChannels'

type IndexEvent = IpcMainInvokeEvent
type IpcLike = Pick<IpcRegistrar<IndexEvent>, 'handle'>

export type IndexServiceIpcDeps = {
  connect: (sender: WebContents) => IpcResult<'index-service:connect'>
  assertTrustedVaultRoot: (root: unknown) => Promise<string>
  vaultReady: (root: string) => Promise<IpcResult<'index-service:vaultReady'>>
  grantVault: (webContentsId: number, root: string, vaultId: string) => Promise<void>
  assertSenderVaultRoot: (senderId: number, root: unknown) => Promise<string>
  indexed: (root: string) => Promise<IpcResult<'index-service:indexed'>>
  rebuild: (root: string) => Promise<IpcResult<'index-service:rebuildVault'>>
}

export function registerIndexServiceIpc(ipc: IpcLike, deps: IndexServiceIpcDeps): void {
  // The device index service (READ-6): a window's MessagePort into it, and the copied-vault
  // answer (the service holds `vaultId` from another folder that still carries it).
  ipc.handle('index-service:connect', (event) => deps.connect(event.sender))
  // A window's boot waits for its vault: built and caught up in the service (or refused as a copy).
  // Its ports may read the vault from then on (SEC-1: only a vault the window mounted).
  ipc.handle('index-service:vaultReady', async (event, root) => {
    const trustedRoot = await deps.assertTrustedVaultRoot(root)
    const ready = await deps.vaultReady(trustedRoot)
    if (ready.ok) await deps.grantVault(event.sender.id, trustedRoot, ready.vaultId)
    return ready
  })
  // Read-your-writes: the writes the vault's queue reported so far are indexed.
  ipc.handle('index-service:indexed', async (event, root) => deps.indexed(await deps.assertSenderVaultRoot(event.sender.id, root)))
  // The Settings "Rebuild index" button. The window may read the id this rebuild
  // answered, so a port that held another id of the same folder refetches (READ-6).
  ipc.handle('index-service:rebuildVault', async (event, root) => {
    const trustedRoot = await deps.assertSenderVaultRoot(event.sender.id, root)
    const rebuilt = await deps.rebuild(trustedRoot)
    if (rebuilt) await deps.grantVault(event.sender.id, trustedRoot, rebuilt.vaultId)
    return rebuilt
  })
}
