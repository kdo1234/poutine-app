/**
 * biometric:* IPC. Touch ID on the Mac; the renderer only learns available or not.
 */
import type { IpcRegistrar } from '../src/platform/ipcChannels'

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

export type BiometricIpcDeps = {
  canPromptTouchID: () => boolean
  promptTouchID: (prompt: string) => Promise<void>
}

export function registerBiometricIpc(ipc: IpcLike, deps: BiometricIpcDeps): void {
  ipc.handle('biometric:check', () => {
    try {
      const available = deps.canPromptTouchID()
      return { available, biometryType: available ? 'touchID' as const : 'none' as const }
    } catch {
      return { available: false, biometryType: 'none' as const }
    }
  })
  ipc.handle('biometric:authenticate', async (_event, options) => {
    try {
      await deps.promptTouchID(options?.prompt ?? 'Unlock Poutine')
      return { success: true as const }
    } catch {
      // Touch ID rejects alike for a cancel, a failed match and no enrolled finger: the lock screen stays.
      return { success: false as const, reason: 'not-authenticated' as const }
    }
  })
}
