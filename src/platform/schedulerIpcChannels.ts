/**
 * scheduler:* rows of the IPC channel table. ipcComposition.ts spreads them into the
 * table main and the preload import at runtime.
 */
import { invoke, v } from './ipcContract'

export const schedulerIpcChannels = {
  // scheduler
  'scheduler:acquireLease': invoke<{ granted: boolean }>()(v.string, v.optional(v.string), v.optional(v.oneOf('routine', 'tracker-mirror', 'note-checkbox-ticks'))),
  'scheduler:releaseLease': invoke<void>()(v.string, v.optional(v.string), v.optional(v.oneOf('routine', 'tracker-mirror', 'note-checkbox-ticks'))),
} as const
