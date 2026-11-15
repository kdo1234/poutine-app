/**
 * biometric:* rows of the IPC channel table. ipcComposition.ts spreads them into the
 * table main and the preload import at runtime.
 */
import { invoke, v } from './ipcContract'

export const biometricIpcChannels = {
  // biometric
  'biometric:check': invoke<{ available: boolean; biometryType: 'faceID' | 'touchID' | 'opticID' | 'passcode' | 'none' }>()(),
  'biometric:authenticate': invoke<{ success: true } | { success: false; reason: 'not-authenticated' }>()(v.optional(v.shape<{ prompt?: string }>()({ prompt: v.optional(v.string) }))),
} as const
