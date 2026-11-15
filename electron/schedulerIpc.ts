/**
 * scheduler:* IPC. One window holds a vault's lease; main passes the lease owner.
 */
import type { IpcMainInvokeEvent } from 'electron'
import { isRunLeasePurpose, type RunLeasePurpose } from '../src/domain/routineLease'
import type { IpcRegistrar } from '../src/platform/ipcChannels'

type SchedulerEvent = IpcMainInvokeEvent
type IpcLike = Pick<IpcRegistrar<SchedulerEvent>, 'handle'>

export type SchedulerIpcDeps = {
  assertSenderVaultRoot: (senderId: number, root: unknown) => Promise<string>
  acquire: (root: string, windowId: number, vaultId: string | null, purpose: RunLeasePurpose) => { granted: boolean }
  release: (root: string, windowId: number, vaultId: string | null, purpose: RunLeasePurpose) => void
}

export function registerSchedulerIpc(ipc: IpcLike, deps: SchedulerIpcDeps): void {
  // `purpose`: the scheduler's lease (default) or the tracker mirror's — one window per vault each.
  ipc.handle('scheduler:acquireLease', async (event, root, vaultId, purpose) =>
    ({ granted: deps.acquire(await deps.assertSenderVaultRoot(event.sender.id, root), event.sender.id, typeof vaultId === 'string' ? vaultId : null, isRunLeasePurpose(purpose) ? purpose : 'routine').granted }))
  ipc.handle('scheduler:releaseLease', async (event, root, vaultId, purpose) => {
    deps.release(await deps.assertSenderVaultRoot(event.sender.id, root), event.sender.id, typeof vaultId === 'string' ? vaultId : null, isRunLeasePurpose(purpose) ? purpose : 'routine')
  })
}
