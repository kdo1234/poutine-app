/**
 * mlx:* rows of the IPC channel table. ipcComposition.ts spreads them into the
 * table main and the preload import at runtime.
 */
import { invoke, v } from './ipcContract'

export const mlxIpcChannels = {
  // mlx
  'mlx:ensureServer': invoke<{ baseUrl: string; leaseId: string }>()(v.string),
  'mlx:releaseServer': invoke<void>()(v.string),
  'mlx:probe': invoke<{ installed: boolean; detail?: string; models?: string[] }>()(),
} as const
