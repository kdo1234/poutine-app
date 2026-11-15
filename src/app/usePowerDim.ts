import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { updateAppSettingsEntries } from '../services/appSettingsPatch'
import { logRuntimeError } from '../services/logger'
import {
  defaultPowerDimSettings,
  getPowerDimSettings,
  getPowerDimState,
  notifyPowerDimInteraction,
  onPowerDimSettingsChanged,
  onPowerDimStateChanged,
  notifyPowerDimSettingsWritten,
  onPowerDimSettingsChangeRequested,
  unavailablePowerDimState,
  type IPadPowerDimEvent,
  type IPadPowerDimSettings,
} from '../platform/powerDim'
import { powerDimWorkloadPolicy } from './powerDimWorkloadPolicy'
import { nowMs } from '../domain/dateKeys'

const optimisticAvailablePowerDimState: IPadPowerDimEvent = {
  ...unavailablePowerDimState,
  availability: { available: true },
}

/** The one save of the iPad power-dim setting: the settings writer saves the file, then native applies it. */
async function writePowerDimSettings(patch: Partial<IPadPowerDimSettings>): Promise<IPadPowerDimSettings> {
  await updateAppSettingsEntries('ipadPowerDim', { set: patch })
  return notifyPowerDimSettingsWritten()
}

export function useInstallPowerDimRuntime(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return undefined
    const unsubscribeRequests = onPowerDimSettingsChangeRequested((patch) => {
      writePowerDimSettings(patch).catch((error: unknown) => logRuntimeError('power_dim.settings_write_failed', error))
    })
    let active = true
    const pending = getPowerDimState()
    void (async () => {
      let event: Awaited<typeof pending>
      try {
        event = await pending
      } catch (error) {
        // best-effort: the policy keeps its last event until the next state change arrives.
        logRuntimeError('power_dim.state_load_failed', error)
        return
      }
      if (active) powerDimWorkloadPolicy.setEvent(event)
    })()
    const unsubscribe = onPowerDimStateChanged((event) => {
      powerDimWorkloadPolicy.setEvent(event)
    })
    return () => {
      active = false
      unsubscribe()
      unsubscribeRequests()
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return undefined
    let lastSentAt = 0
    const sendInteraction = () => {
      const now = nowMs()
      if (now - lastSentAt < 500) return
      lastSentAt = now
      void notifyPowerDimInteraction()
    }
    const passiveOptions: AddEventListenerOptions = { capture: true, passive: true }
    const captureOptions: AddEventListenerOptions = { capture: true }
    window.addEventListener('pointerdown', sendInteraction, passiveOptions)
    window.addEventListener('pointermove', sendInteraction, passiveOptions)
    window.addEventListener('keydown', sendInteraction, captureOptions)
    window.addEventListener('wheel', sendInteraction, passiveOptions)
    window.addEventListener('scroll', sendInteraction, passiveOptions)
    window.addEventListener('compositionstart', sendInteraction, captureOptions)
    return () => {
      window.removeEventListener('pointerdown', sendInteraction, passiveOptions)
      window.removeEventListener('pointermove', sendInteraction, passiveOptions)
      window.removeEventListener('keydown', sendInteraction, captureOptions)
      window.removeEventListener('wheel', sendInteraction, passiveOptions)
      window.removeEventListener('scroll', sendInteraction, passiveOptions)
      window.removeEventListener('compositionstart', sendInteraction, captureOptions)
    }
  }, [enabled])
}

export function usePowerDimControl(enabled: boolean) {
  const [event, setEvent] = useState<IPadPowerDimEvent>(unavailablePowerDimState)
  const [settings, setSettings] = useState<IPadPowerDimSettings>(defaultPowerDimSettings)
  const workloadState = useSyncExternalStore(
    powerDimWorkloadPolicy.subscribe.bind(powerDimWorkloadPolicy),
    powerDimWorkloadPolicy.getSnapshot.bind(powerDimWorkloadPolicy),
    powerDimWorkloadPolicy.getSnapshot.bind(powerDimWorkloadPolicy),
  )

  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let retryCount = 0
    const loadState = () => {
      const pendingState = getPowerDimState()
      void (async () => {
        let nextEvent: Awaited<typeof pendingState>
        try {
          nextEvent = await pendingState
        } catch (error) {
          logRuntimeError('power_dim.state_load_failed', error)
          return
        }
        if (!active) return
        const bridgeFallback = !nextEvent.availability.available && nextEvent.availability.reason === 'not-ipad'
        const displayEvent = bridgeFallback ? optimisticAvailablePowerDimState : nextEvent
        setEvent(displayEvent)
        powerDimWorkloadPolicy.setEvent(displayEvent)
        if (!nextEvent.availability.available && retryCount < 8) {
          retryCount += 1
          retryTimer = setTimeout(loadState, 250)
        }
      })()
    }
    loadState()
    const pendingSettings = getPowerDimSettings()
    void (async () => {
      let nextSettings: Awaited<typeof pendingSettings>
      try {
        nextSettings = await pendingSettings
      } catch (error) {
        // best-effort: the section shows the default settings until a change event arrives.
        logRuntimeError('power_dim.settings_load_failed', error)
        return
      }
      if (active) setSettings(nextSettings)
    })()
    const unsubscribeState = onPowerDimStateChanged((nextEvent) => {
      setEvent(nextEvent)
      powerDimWorkloadPolicy.setEvent(nextEvent)
    })
    const unsubscribeSettings = onPowerDimSettingsChanged((nextSettings) => {
      setSettings(nextSettings)
    })
    return () => {
      active = false
      if (retryTimer) clearTimeout(retryTimer)
      unsubscribeState()
      unsubscribeSettings()
    }
  }, [enabled])

  const setEnabled = useCallback(async (nextEnabled: boolean) => {
    const nextSettings = await writePowerDimSettings({ enabled: nextEnabled })
    setSettings(nextSettings)
  }, [])

  return {
    event: enabled
      ? (event === unavailablePowerDimState ? optimisticAvailablePowerDimState : event)
      : unavailablePowerDimState,
    settings: enabled ? settings : defaultPowerDimSettings,
    workloadState,
    setEnabled,
  }
}
