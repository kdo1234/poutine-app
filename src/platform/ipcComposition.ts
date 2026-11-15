/**
 * The IPC channel table for main and the preload. Domain rows stay beside their
 * register*Ipc module; this file is their only runtime composition. A renderer
 * may import type from here and nothing else.
 */
import { backupVaultChannel, ipcChannels as domainIpcChannels } from './ipcChannels'
import { appIpcChannels } from './appIpcChannels'
import { audioIpcChannels } from './audioIpcChannels'
import { biometricIpcChannels } from './biometricIpcChannels'
import { browserIpcChannels } from './browserIpcChannels'
import { captureIpcChannels } from './captureIpcChannels'
import { codingAgentIpcChannels } from './codingAgentIpcChannels'
import { editUndoMenuIpcChannels } from './editUndoMenuIpcChannels'
import { indexServiceIpcChannels } from './indexServiceIpcChannels'
import { lanSyncIpcChannels } from './lanSyncIpcChannels'
import { mlxIpcChannels } from './mlxIpcChannels'
import { schedulerIpcChannels } from './schedulerIpcChannels'
import { vaultIpcChannels } from './vaultIpcChannels'
import { windowSessionIpcChannels } from './windowSessionIpcChannels'

export const ipcChannels = {
  ...domainIpcChannels,
  ...appIpcChannels,
  ...audioIpcChannels,
  ...biometricIpcChannels,
  ...browserIpcChannels,
  ...captureIpcChannels,
  ...codingAgentIpcChannels,
  ...editUndoMenuIpcChannels,
  ...indexServiceIpcChannels,
  ...lanSyncIpcChannels,
  ...mlxIpcChannels,
  ...schedulerIpcChannels,
  ...vaultIpcChannels,
  ...windowSessionIpcChannels,
}

export {
  backupVaultChannel,
}
export type {
  IpcArgs,
  IpcInvokeChannel,
  IpcMessageChannel,
  IpcResult,
  VaultBatchIpcOp,
} from './ipcChannels'
