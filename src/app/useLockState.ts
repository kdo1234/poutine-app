import { useCallback, useEffect, useRef, useState } from 'react'
import type { LockTimeout } from './types'
import { isMobileBuild } from './deviceClass'
import { desktopHostBridge } from './platformPolicy'
import { publishPermissionDenied, resolvePermissionDenied } from './appNoticeStore'
import { holdAppInert } from '../components/holdAppInert'
import { closeOpenOverlayLayers, holdLockKeys } from '../components/modalLayer'
import { nowMs } from '../domain/dateKeys'

// True when running in the Electron app — asked of the platform policy, not
// inferred here from the window.poutine bridge (APP-3).
function isElectronBuild() {
  return desktopHostBridge() !== null
}

export type BiometricType = 'faceID' | 'touchID' | 'opticID' | 'passcode' | 'none'

const timeoutMs: Record<LockTimeout, number> = {
  immediately: 0,
  '1min': 60_000,
  '5min': 300_000,
  onRestart: Infinity,
}

export interface LockStateResult {
  isLocked: boolean
  lockEnabled: boolean
  lockTimeout: LockTimeout
  biometricType: BiometricType
  setLockEnabled: (enabled: boolean) => void
  setLockTimeout: (timeout: LockTimeout) => void
  unlock: () => Promise<boolean>
  onLockSettingsLoaded: (lockEnabled: boolean, lockTimeout: LockTimeout) => void
}

export function useLockState(): LockStateResult {
  const [isLocked, setIsLocked] = useState(false)
  const [lockEnabled, setLockEnabled] = useState(false)
  const [lockTimeout, setLockTimeout] = useState<LockTimeout>('onRestart')
  const [biometricType, setBiometricType] = useState<BiometricType>('none')
  const [biometryDenied, setBiometryDenied] = useState(false)
  const lockEnabledRef = useRef(false)
  const lockTimeoutRef = useRef<LockTimeout>('onRestart')
  const backgroundedAtRef = useRef<number | null>(null)
  const settingsLoadedRef = useRef(false)

  useEffect(() => { lockEnabledRef.current = lockEnabled }, [lockEnabled])
  useEffect(() => { lockTimeoutRef.current = lockTimeout }, [lockTimeout])

  // Check biometric availability on both mobile (Capacitor) and Electron (IPC).
  useEffect(() => {
    let disposed = false
    const updateBiometricType = (biometryType: string | undefined) => {
      if (!disposed) setBiometricType((biometryType ?? 'none') as BiometricType)
    }
    if (isMobileBuild()) {
      import('../platform/capacitorPlatformApi').then(({ PoutineSecurity }) => {
        void (async () => {
          try {
            const { biometryType, biometryDenied: denied } = await PoutineSecurity.checkBiometricAvailability()
            updateBiometricType(biometryType)
            if (!disposed) setBiometryDenied(denied === true)
          } catch {
            // best-effort: biometric availability is unknown when the platform has none
          }
        })()
      // best-effort: the mobile security plugin is absent off device
      }).catch(() => {})
    } else if (isElectronBuild()) {
      void (async () => {
        try {
          const availability = await window.poutine?.checkBiometricAvailability?.()
          if (!availability) return
          const { biometryType } = availability
          return updateBiometricType(biometryType)
        } catch {
          // best-effort: biometric availability is unknown when the platform has none
        }
      })()
    }
    return () => { disposed = true }
  }, [])

  // Z13: Face ID turned off for Poutine while the lock is on: its notice says where to turn it back on.
  useEffect(() => {
    if (biometryDenied && lockEnabled) publishPermissionDenied('biometrics')
    else resolvePermissionDenied('biometrics')
  }, [biometryDenied, lockEnabled])

  // Background/foreground detection for the time-based lock timeouts.
  // Mobile uses native app lifecycle events; Electron uses window blur/focus
  // and power suspend/resume.
  useEffect(() => {
    if (!isMobileBuild() && !isElectronBuild()) return

    const onCheckpoint = () => {
      backgroundedAtRef.current = nowMs()
      if (settingsLoadedRef.current && lockEnabledRef.current && lockTimeoutRef.current === 'immediately') {
        setIsLocked(true)
      }
    }

    const onForeground = () => {
      if (!settingsLoadedRef.current || !lockEnabledRef.current) return
      const timeout = lockTimeoutRef.current
      if (timeout === 'onRestart') return
      const backgroundedAt = backgroundedAtRef.current
      // null means we weren't actually backgrounded (e.g. right after unlock) — skip
      if (backgroundedAt === null) return
      const elapsed = nowMs() - backgroundedAt
      if (elapsed >= timeoutMs[timeout]) setIsLocked(true)
    }

    if (isMobileBuild()) {
      window.addEventListener('poutineAppCheckpoint', onCheckpoint)
      window.addEventListener('poutineAppForeground', onForeground)
      return () => {
        window.removeEventListener('poutineAppCheckpoint', onCheckpoint)
        window.removeEventListener('poutineAppForeground', onForeground)
      }
    } else {
      // Electron: blur = went to background, focus = came to foreground.
      // Also fire checkpoint/foreground on power suspend/resume (screen lock).
      window.addEventListener('blur', onCheckpoint)
      window.addEventListener('focus', onForeground)
      const unsubPower = window.poutine?.onPowerEvent?.((event) => {
        if (event.type === 'suspend') onCheckpoint()
        else if (event.type === 'resume') onForeground()
      })
      return () => {
        window.removeEventListener('blur', onCheckpoint)
        window.removeEventListener('focus', onForeground)
        unsubPower?.()
      }
    }
  }, [])

  // Foreground inactivity timer — only for timeout values that have a meaningful
  // idle duration (1min, 5min). 'onRestart' never idles; 'immediately' is
  // background-only (0 ms idle makes no sense for foreground interaction).
  useEffect(() => {
    if (!isMobileBuild() && !isElectronBuild()) return
    if (!lockEnabled || isLocked) return
    const ms = lockTimeout === '1min' ? timeoutMs['1min'] : lockTimeout === '5min' ? timeoutMs['5min'] : null
    if (ms === null) return

    let timer: ReturnType<typeof setTimeout> | null = null

    const resetTimer = () => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => setIsLocked(true), ms)
    }

    const IDLE_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'scroll'] as const
    for (const event of IDLE_EVENTS) window.addEventListener(event, resetTimer, { passive: true, capture: true })
    resetTimer() // start the clock immediately

    return () => {
      if (timer !== null) clearTimeout(timer)
      for (const event of IDLE_EVENTS) window.removeEventListener(event, resetTimer, { capture: true })
    }
  }, [lockEnabled, lockTimeout, isLocked])

  // A focused control under the painted lock can still take keys. Close every layer, then
  // hold the rest of the app inert and park focus on the unlock control until unlock.
  useEffect(() => {
    const shown = (isMobileBuild() || isElectronBuild()) && isLocked
    if (!shown) return undefined
    const releaseKeys = holdLockKeys()
    closeOpenOverlayLayers()
    const returnFocus = document.activeElement
    const lockScreen = document.querySelector('.app-lock-screen')
    if (!(lockScreen instanceof HTMLElement)) return releaseKeys
    const releaseInert = holdAppInert(lockScreen)
    const unlockButton = lockScreen.querySelector<HTMLElement>('button:not([disabled])')
    unlockButton?.focus()
    return () => {
      releaseInert()
      releaseKeys()
      if (
        returnFocus instanceof HTMLElement
        && returnFocus !== document.body
        && returnFocus.isConnected
        && !lockScreen.contains(returnFocus)
        && !returnFocus.closest('[inert]')
      ) returnFocus.focus()
    }
  }, [isLocked])

  const unlock = useCallback(async (): Promise<boolean> => {
    if (isMobileBuild()) {
      try {
        const { PoutineSecurity } = await import('../platform/capacitorPlatformApi')
        const result = await PoutineSecurity.authenticateWithBiometrics({ reason: 'Unlock Poutine' })
        if (result.success) { setIsLocked(false); return true }
        return false
      } catch {
        // best-effort: a biometric unlock that fails or is dismissed stays locked
        return false
      }
    } else if (isElectronBuild()) {
      try {
        const result = await window.poutine?.authenticateWithBiometrics?.({ prompt: 'Unlock Poutine' })
        if (result?.success) {
          // Clear the backgrounded timestamp before unlocking so the focus event
          // that fires when the Touch ID dialog closes doesn't immediately re-lock.
          backgroundedAtRef.current = null
          setIsLocked(false)
          return true
        }
        return false
      } catch {
        // best-effort: a biometric unlock that fails or is dismissed stays locked
        return false
      }
    }
    setIsLocked(false)
    return true
  }, [])

  const onLockSettingsLoaded = useCallback((enabled: boolean, timeout: LockTimeout) => {
    settingsLoadedRef.current = true
    setLockEnabled(enabled)
    setLockTimeout(timeout)
    if (enabled) {
      setIsLocked(true)
    }
  }, [])

  return {
    isLocked: (isMobileBuild() || isElectronBuild()) ? isLocked : false,
    lockEnabled,
    lockTimeout,
    biometricType,
    setLockEnabled,
    setLockTimeout,
    unlock,
    onLockSettingsLoaded,
  }
}
