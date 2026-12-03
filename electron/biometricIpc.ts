/**
 * biometric:* IPC. Touch ID on the Mac. Windows uses its presence owner (Hello, or a
 * password prompt). The renderer only learns available or not.
 */
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { featureOwner } from './platform/owner'
import type { WindowsPresence } from './platform/win32/presence'

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

export type BiometricIpcDeps = {
  platform: NodeJS.Platform
  canPromptTouchID: () => boolean
  promptTouchID: (prompt: string) => Promise<void>
  windowsPresence: WindowsPresence | null
}

function windowsPresence(deps: BiometricIpcDeps): WindowsPresence | null {
  return featureOwner(deps.platform, { win32: deps.windowsPresence ?? undefined }) ?? null
}

export function registerBiometricIpc(ipc: IpcLike, deps: BiometricIpcDeps): void {
  ipc.handle('biometric:check', async () => {
    if (deps.platform === 'darwin') {
      try {
        const available = deps.canPromptTouchID()
        return { available, biometryType: available ? 'touchID' as const : 'none' as const }
      } catch {
        return { available: false, biometryType: 'none' as const }
      }
    }
    const presence = windowsPresence(deps)
    if (!presence) return { available: false, biometryType: 'none' as const }
    try {
      const exists = await presence.credentialExists()
      // Hello is not Touch ID. The password fallback is the passcode label.
      return { available: true, biometryType: exists ? 'none' as const : 'passcode' as const }
    } catch {
      return { available: false, biometryType: 'none' as const }
    }
  })
  ipc.handle('biometric:authenticate', async (_event, options) => {
    const prompt = options?.prompt ?? 'Unlock Poutine'
    if (deps.platform === 'darwin') {
      try {
        await deps.promptTouchID(prompt)
        return { success: true as const }
      } catch {
        // Touch ID rejects alike for a cancel, a failed match and no enrolled finger: the lock screen stays.
        return { success: false as const, reason: 'not-authenticated' as const }
      }
    }
    const presence = windowsPresence(deps)
    if (!presence) return { success: false as const, reason: 'not-authenticated' as const }
    try {
      const result = await presence.authenticate(prompt)
      return result.success ? { success: true as const } : { success: false as const, reason: 'not-authenticated' as const }
    } catch {
      // A Windows presence prompt that fails leaves the lock screen up.
      return { success: false as const, reason: 'not-authenticated' as const }
    }
  })
}
