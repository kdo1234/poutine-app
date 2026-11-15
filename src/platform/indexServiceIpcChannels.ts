/**
 * index-service:* rows of the IPC channel table. ipcComposition.ts spreads them into the
 * table main and the preload import at runtime.
 */
import type { DeviceIndexIndexed, DeviceIndexVaultReady } from './vaultPlatformTypes'
import { invoke, v } from './ipcContract'

export const indexServiceIpcChannels = {
  // index
  'index-service:connect': invoke<{ ok: true; portId: string }>()(),
  'index-service:vaultReady': invoke<DeviceIndexVaultReady>()(v.string),
  'index-service:indexed': invoke<DeviceIndexIndexed | null>()(v.string),
  'index-service:rebuildVault': invoke<DeviceIndexIndexed | null>()(v.string),
} as const
