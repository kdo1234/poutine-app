import { useState } from 'react'
import type { BiometricType } from '../app/useLockState'
import { TextButton } from './TextButton'
import '../styles/app-lock.css'

interface AppLockScreenProps {
  onUnlock: () => Promise<boolean>
  biometricType: BiometricType
}

function biometricLabel(biometryType: BiometricType): string {
  if (biometryType === 'faceID') return 'Unlock with Face ID'
  if (biometryType === 'touchID') return 'Unlock with Touch ID'
  if (biometryType === 'opticID') return 'Unlock with Optic ID'
  if (biometryType === 'passcode') return 'Unlock with Passcode'
  return 'Unlock'
}

export function AppLockScreen({ onUnlock, biometricType }: AppLockScreenProps) {
  const [authenticating, setAuthenticating] = useState(false)
  const [failed, setFailed] = useState(false)

  const handleUnlock = async () => {
    if (authenticating) return
    setAuthenticating(true)
    setFailed(false)
    const success = await onUnlock()
    if (!success) setFailed(true)
    setAuthenticating(false)
  }

  return (
    <div className="app-lock-screen">
      <div className="app-lock-content">
        <div className="app-lock-icon" aria-hidden="true">🔒</div>
        <div className="app-lock-title">Poutine</div>
        <div className="app-lock-subtitle">Locked</div>
        {failed && (
          <div className="app-lock-error" role="alert">
            Authentication failed. Try again.
          </div>
        )}
        <TextButton
          className="app-lock-button"
          onClick={handleUnlock}
          disabled={authenticating}
          aria-label={biometricLabel(biometricType)}
        >
          {authenticating ? 'Authenticating…' : biometricLabel(biometricType)}
        </TextButton>
      </div>
    </div>
  )
}
