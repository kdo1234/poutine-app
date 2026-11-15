/**
 * mlx:* IPC. Each request holds its server until the renderer releases it.
 */
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { ensureMlxServer, releaseMlxServer, releaseMlxServerHolder } from './mlxServer'
import { probeMlxLm, type MlxRuntimeResolver } from './mlxServerPool'

type MlxEvent = IpcMainInvokeEvent
type IpcLike = Pick<IpcRegistrar<MlxEvent>, 'handle'>

export type MlxIpcDeps = {
  runtime: MlxRuntimeResolver
}

export function registerMlxIpc(ipc: IpcLike, deps: MlxIpcDeps): void {
  // Each request holds its server (a lease) until the renderer releases it, so a server is
  // never stopped mid-request; a renderer that goes away releases what it still held.
  const mlxLeaseHolders = new Set<number>()
  // A server that cannot start rejects with its cause; the model call shows it.
  ipc.handle('mlx:ensureServer', async (event, model) => {
    if (typeof model !== 'string' || !model) throw new Error('Pick an MLX model first.')
    const sender = event.sender
    const holder = `webContents:${sender.id}`
    if (!mlxLeaseHolders.has(sender.id)) {
      mlxLeaseHolders.add(sender.id)
      sender.once('destroyed', () => {
        mlxLeaseHolders.delete(sender.id)
        releaseMlxServerHolder(holder)
      })
    }
    return ensureMlxServer(deps.runtime, model, holder)
  })
  ipc.handle('mlx:releaseServer', (_event, leaseId) => {
    if (typeof leaseId === 'string') releaseMlxServer(leaseId)
  })
  ipc.handle('mlx:probe', () => probeMlxLm(deps.runtime))
}
