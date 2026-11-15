import { useEffect, useState } from 'react'
import { House } from 'lucide-react'
import type { HomeArrivalState } from '../platform/lanBackgroundSyncTypes'
import { platformApi } from '../platform/platformApi'
import { publishPermissionDenied } from '../app/appNoticeStore'
import { logRuntimeError } from '../services/logger'
import { showLocationRevokedNotice } from '../app/useLocationRevokedNotice'
import { TextButton } from './TextButton'
import { SettingsToggleRow, StatusLine } from './FormAtoms'
import { errorMessage } from '../domain/errors.ts'

/**
 * iPhone/iPad Settings → "Sync when I get home" (L2; ownership in
 * docs/ui-component-strategy.md "Background Sync Settings"). Opt-in: location
 * permission is asked only when it is turned on; "Set home" records one geofence on
 * this device (never synced); arriving runs a short LAN sync. Turning it off stops
 * monitoring and forgets home. Renders nothing where the platform can't do it.
 */
export function HomeArrivalSyncSettings() {
  const api = platformApi()
  const available = Boolean(api?.homeArrivalState && api.setHomeArrivalEnabled)
  const [state, setState] = useState<HomeArrivalState | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)

  useEffect(() => {
    const bridge = platformApi()
    if (!bridge?.homeArrivalState) return undefined
    let cancelled = false
    // Read now and on every foreground: Location turned off in the system Settings turns the option off natively.
    const read = () => {
      const pending = bridge.homeArrivalState?.()
      if (!pending) return
      void (async () => {
        try {
          const next = await pending
          if (!cancelled) setState(next)
        } catch (error) {
          logRuntimeError('settings.home_arrival_state_failed', error)
        }
      })()
    }
    read()
    window.addEventListener('poutineAppForeground', read)
    return () => {
      cancelled = true
      window.removeEventListener('poutineAppForeground', read)
    }
  }, [])

  if (!available || !state) return null

  const run = async (action: () => Promise<HomeArrivalState> | undefined, success?: string) => {
    setBusy(true)
    setMessage(null)
    try {
      const next = await action()
      if (next) setState(next)
      if (success) setMessage({ text: success, error: false })
      return next
    } catch (error) {
      setMessage({ text: errorMessage(error), error: true })
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (enabled: boolean) => {
    const next = await run(() => api?.setHomeArrivalEnabled?.(enabled))
    if (enabled && next && !next.enabled && next.authorization === 'denied') publishPermissionDenied('location')
    else if (next) showLocationRevokedNotice(next)
  }

  return (
    <section className="settings-section" aria-label="Sync when I get home">
      <div className="settings-inline-section">
        <SettingsToggleRow
          title="Sync when I get home"
          description="When you arrive home, Poutine wakes briefly and syncs with your Mac over Wi-Fi. Only your home area is kept, on this device; nothing about where you go is stored or synced."
          checked={state.enabled}
          disabled={busy}
          onChange={(checked) => void toggle(checked)}
        />
        {state.enabled ? (
          <div className="settings-action-list">
            <TextButton icon={<House size={14} aria-hidden="true" />} disabled={busy} aria-label="Set home to my current location"
              onClick={() => void run(() => api?.setHomeToCurrentLocation?.(), 'Home is set to where you are now.')}>
              {state.homeSet ? 'Update home to here' : 'Set home to here'}
            </TextButton>
          </div>
        ) : null}
        {state.enabled ? (
          <small className="settings-muted">
            {state.homeSet ? 'Home is set. Poutine syncs each time you arrive.' : 'Set home while you are at home.'}
          </small>
        ) : null}
        {state.locationRevoked ? (
          <StatusLine error>
            {state.authorization === 'whenInUse'
              ? 'Location must be set to “Always” in Settings, so this is off. Choose Always, then switch this on again.'
              : 'Location was turned off for Poutine in Settings, so this is off. Turn Location back on, then switch this on again.'}
          </StatusLine>
        ) : null}
        {message ? <StatusLine error={message.error}>{message.text}</StatusLine> : null}
      </div>
    </section>
  )
}
