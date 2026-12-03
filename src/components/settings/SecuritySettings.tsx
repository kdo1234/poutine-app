import { useState } from 'react'
import { Lock } from 'lucide-react'
import { useDeviceClass } from '../../app/deviceClassContext'
import { isWindowsDeviceClass } from '../../domain/deviceClass'
import type { LockTimeout } from '../../app/types'
import type { BiometricType } from '../../app/useLockState'
import type { LatestAsync } from '../../app/useLatestAsync'
import { errorMessageOr } from '../../domain/errors'
import type { SecurityPostureResult } from '../../platform/hostIntegrationTypes'
import { LoadStateNotice } from '../LoadStateNotice'
import { RadioGroup, SettingsToggleRow, StatusLine } from '../FormAtoms'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextButton } from '../TextButton'

const biometricUnlockLabel: Record<Exclude<BiometricType, 'none'>, string> = {
  faceID: 'Face ID',
  touchID: 'Touch ID',
  opticID: 'Optic ID',
  passcode: 'Device passcode',
}

const lockTimeoutOptions: Array<{ id: LockTimeout; label: string }> = [
  { id: 'immediately', label: 'Immediately' },
  { id: '1min', label: 'After 1 minute' },
  { id: '5min', label: 'After 5 minutes' },
  { id: 'onRestart', label: 'On app restart only' },
]

export type SecuritySettingsProps = Pick<SettingsPanelProps, 'onGetSecurityPosture' | 'onOpenFileVaultSettings' | 'lockEnabled' | 'onLockEnabledChange' | 'lockTimeout' | 'onLockTimeoutChange' | 'biometricType'> & {
  mobileBuild: boolean
  /** Stays in the panel because it also decides whether this section is shown. */
  securityPostureLoad: LatestAsync<SecurityPostureResult | null>
  showLockControls: boolean
}

/** Settings › Security. The posture load stays in the panel; this section owns the FileVault action. */
export function SecuritySettings({
  onGetSecurityPosture,
  onOpenFileVaultSettings,
  lockEnabled,
  onLockEnabledChange,
  lockTimeout,
  onLockTimeoutChange,
  biometricType,
  mobileBuild,
  securityPostureLoad,
  showLockControls,
}: SecuritySettingsProps) {
  const windows = isWindowsDeviceClass(useDeviceClass())
  const encryptionName = windows ? 'BitLocker' : 'FileVault'
  const unlockMethodLabel = mobileBuild
    ? (biometricType && biometricType !== 'none' ? biometricUnlockLabel[biometricType] : undefined)
    : windows ? 'Windows Hello or a password' : 'Touch ID or password'
  const securityPosture = securityPostureLoad.state.phase === 'ready' && securityPostureLoad.state.value?.ok ? securityPostureLoad.state.value : null
  const [fileVaultSettingsMessage, setFileVaultSettingsMessage] = useState('')
  const openFileVaultSettings = async () => {
    if (!onOpenFileVaultSettings) return
    setFileVaultSettingsMessage('')
    try {
      const result = await onOpenFileVaultSettings()
      if (!result.ok) setFileVaultSettingsMessage('FileVault settings are only available on macOS.')
    } catch (error) {
      setFileVaultSettingsMessage(errorMessageOr(error, 'Unable to open FileVault settings.'))
    }
  }
  return (
    <section className="settings-section">
      <h2>Security</h2>
      {onGetSecurityPosture && securityPostureLoad.state.phase !== 'ready' ? (
        <LoadStateNotice state={securityPostureLoad.state} what="the device encryption status" onRetry={securityPostureLoad.retry} />
      ) : null}
      {securityPostureLoad.state.phase === 'ready' && securityPostureLoad.state.value?.ok === false ? (
        <small className="settings-muted">Device encryption status could not be determined.</small>
      ) : null}
      {securityPosture ? (
        <div className="settings-security-control">
          <div className="settings-security-auth-row">
            <span className="settings-security-auth-copy">
              <strong>Device encryption</strong>
              {securityPosture.fileVault === 'on' ? (
                <small>{encryptionName} is on. Vault files are encrypted at rest{windows ? '' : ' by macOS'}.</small>
              ) : securityPosture.fileVault === 'off' ? (
                <small>{encryptionName} is off. Anyone with this disk can read your vault files. Turning on {encryptionName} is strongly recommended.</small>
              ) : (
                <small>{encryptionName} status could not be determined.</small>
              )}
              {securityPosture.vaultVolume.known && securityPosture.vaultVolume.internal === false && securityPosture.vaultVolume.encrypted === false ? (
                <StatusLine error>This vault is stored on an unencrypted external volume{securityPosture.vaultVolume.volumeName ? ` (${securityPosture.vaultVolume.volumeName})` : ''}. Files there are not protected by {encryptionName}.</StatusLine>
              ) : null}
              {securityPosture.fileVault === 'off' && onOpenFileVaultSettings && !windows ? (
                <TextButton icon={<Lock size={14} />} onClick={() => void openFileVaultSettings()}>
                  Open FileVault Settings
                </TextButton>
              ) : null}
              {fileVaultSettingsMessage ? (
                <StatusLine error>{fileVaultSettingsMessage}</StatusLine>
              ) : null}
            </span>
          </div>
        </div>
      ) : null}
      {showLockControls && onLockEnabledChange ? (
      <div className="settings-security-control">
        <SettingsToggleRow
          title="Require authentication"
          description={unlockMethodLabel ? `${unlockMethodLabel} will be used to unlock.` : undefined}
          checked={lockEnabled ?? false}
          onChange={onLockEnabledChange}
        />
      </div>
      ) : null}
      {showLockControls && onLockTimeoutChange && (
        <div className="settings-inline-section">
          <h3>Lock</h3>
          <RadioGroup
            className="backend-options language-options"
            optionClassName="backend-option"
            label="Lock"
            name="lock-timeout"
            value={lockTimeout}
            options={lockTimeoutOptions.map((opt) => ({ value: opt.id, label: opt.label }))}
            onChange={onLockTimeoutChange}
          />
        </div>
      )}
    </section>
  )
}
