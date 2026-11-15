/**
 * edit-undo-menu IPC. The renderer reports focus and undo labels; main rebuilds the app menu.
 */
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { readEditUndoMenuState, replaceEditUndoMenuState } from './editUndoMenu'

type IpcLike = Pick<IpcRegistrar<unknown, unknown>, 'on'>

export type EditUndoMenuIpcDeps = {
  installApplicationMenu: () => void
}

export function registerEditUndoMenuIpc(ipc: IpcLike, deps: EditUndoMenuIpcDeps): void {
  ipc.on('edit-undo-menu', (_event, payload) => {
    const next = readEditUndoMenuState(payload)
    if (!next || !replaceEditUndoMenuState(next)) return
    deps.installApplicationMenu()
  })
}
