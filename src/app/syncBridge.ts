import { rendererOnlySyncCommandNames, rendererOnlySyncEventKinds, syncHelperCommandNames, syncHelperEventKinds } from '../platform/nativeContracts.generated'
import type { SyncCommand, SyncCommandName, SyncEvent, SyncEventKind } from '../platform/syncBridgeTypes'
export type {
  LanPeerWakeInfo,
  SyncCommand,
  SyncCommandName,
  
  
  SyncEvent,
  SyncEventKind,
  SyncPairedDeviceWire,
} from '../platform/syncBridgeTypes'

export function syncCommand(command: Omit<SyncCommand, 'id'> & { id?: string }): SyncCommand {
  return {
    id: command.id ?? crypto.randomUUID(),
    ...command,
  }
}

const syncCommandNames = new Set<string>([...syncHelperCommandNames, ...rendererOnlySyncCommandNames] satisfies SyncCommandName[])
const syncEventKinds = new Set<string>([...syncHelperEventKinds, ...rendererOnlySyncEventKinds] satisfies SyncEventKind[])

export function isSyncCommand(value: unknown): value is SyncCommand {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<SyncCommand>
  return typeof candidate.id === 'string'
    && typeof candidate.command === 'string'
    && syncCommandNames.has(candidate.command)
}

export function isSyncEvent(value: unknown): value is SyncEvent {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<SyncEvent>
  return typeof candidate.kind === 'string'
    && syncEventKinds.has(candidate.kind)
}
