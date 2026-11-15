import { platformCapability } from '../platform/platformApi'
import type { SecurityPostureResult } from '../platform/hostIntegrationTypes'
import type { IpcResult } from '../platform/ipcChannels'
import { logRuntimeError } from '../services/logger'

export type SettingsSecurityActions = {
  onGetSecurityPosture?: () => Promise<SecurityPostureResult | null>
  /** Rejects when the settings page would not open; 'unsupported-platform' when this OS has none. */
  onOpenFileVaultSettings?: () => Promise<IpcResult<'app:openFileVaultSettings'>>
}

/**
 * Settings "Device Encryption" actions (vault encryption at rest v1, per
 * docs/vault-encryption-design.md). Wired only when this host's fileVault
 * capability is on (Electron on macOS).
 */
export function makeSettingsSecurityActions(): SettingsSecurityActions {
  // fileVault is mac-only in the capability table. A bridge that still has the
  // method on another host must not be called.
  if (!platformCapability('fileVault')) return {}
  return {
    onGetSecurityPosture: async () => {
      const posture = platformCapability('fileVault')?.securityPosture
      if (!posture) return null
      try {
        return await posture()
      } catch (error) {
        logRuntimeError('settings.security_posture_failed', error)
        return null
      }
    },
    onOpenFileVaultSettings: async () => {
      const open = platformCapability('fileVault')?.openFileVaultSettings
      if (!open) return { ok: false, reason: 'unsupported-platform' }
      return open()
    },
  }
}
