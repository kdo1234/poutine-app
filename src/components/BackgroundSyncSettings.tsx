import { useEffect, useState } from 'react'
import { InlineNotice } from './InlineNotice'
import { BellRing, KeyRound, Radar, Trash2 } from 'lucide-react'
import { powerStatusLine, pushResultLabel, sleepProxyLine } from '../app/backgroundSyncSettingsModel'
import type { ApnsPushDevice, ApnsPushResult, LanBackgroundSyncStatus } from '../platform/lanBackgroundSyncTypes'
import { useLanSyncPeerStatuses } from '../app/lanSyncStatusStore'
import { platformApi, platformMethod } from '../platform/platformApi'
import { Pill, SettingsToggleRow, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'
import { LoadStateNotice } from './LoadStateNotice'
import { useLatestAsync } from '../app/useLatestAsync'
import { errorMessage } from '../domain/errors.ts'

function PushDeviceRow({ device, onTest }: { device: ApnsPushDevice; onTest: (deviceId: string) => Promise<ApnsPushResult | undefined> }) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ApnsPushResult | undefined>(device.lastPush)
  const [seenLastPush, setSeenLastPush] = useState(device.lastPush)
  if (seenLastPush !== device.lastPush) {
    setSeenLastPush(device.lastPush)
    setResult(device.lastPush)
  }
  const name = device.deviceName ?? device.deviceId
  const test = async () => {
    setBusy(true)
    try {
      const next = await onTest(device.deviceId)
      if (next) setResult(next)
    } finally {
      setBusy(false)
    }
  }
  const failed = result?.status === 'failed' || result?.status === 'unregistered'
  return (
    <li className="mlx-model-row">
      <div className="mlx-model-info">
        <strong className="mlx-model-name">{name}</strong>
        <span className="on-device-model-pills">
          <Pill className="on-device-model-pill">{device.environment === 'production' ? 'App Store / TestFlight' : 'Development build'}</Pill>
        </span>
        <StatusLine error={failed}>{pushResultLabel(result)}</StatusLine>
      </div>
      <div className="mlx-model-actions">
        <TextButton variant="subtle" icon={<BellRing size={14} aria-hidden="true" />} disabled={busy} aria-label={`Send test push to ${name}`} onClick={() => void test()}>
          {busy ? 'Sending…' : 'Send test push'}
        </TextButton>
      </div>
    </li>
  )
}

/**
 * Settings → Syncing While Devices Sleep (L2; ownership in docs/ui-component-strategy.md
 * "Background Sync Settings"). Desktop only — renders nothing without the Mac bridge.
 * Shows why the Mac is (not) being kept awake, the stay-awake-on-power and open-at-login
 * opt-ins, the silent-push setup (the .p8 is picked and read by the main process; no
 * key or token ever reaches this page), Wake-on-LAN notes and the sleep-proxy check.
 */
export function BackgroundSyncSettings() {
  const api = platformApi()
  // lanSync is off on Windows. The preload still has the method; the capability is what hides this Mac section.
  const readStatus = platformMethod('lanBackgroundSyncSettingsStatus')
  const available = readStatus !== null
  // The section's own read: it decrypts a saved APNs key to show its ids (launch never does).
  const { state, retry, set: setStatus } = useLatestAsync(readStatus, [])
  const [keyIdDraft, setKeyIdDraft] = useState('')
  const [teamIdDraft, setTeamIdDraft] = useState('')
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [checking, setChecking] = useState(false)
  const peers = useLanSyncPeerStatuses()

  useEffect(() => platformMethod('onLanBackgroundSyncStatus')?.((next) => setStatus(next)), [setStatus])

  if (!available) return null
  if (state.phase !== 'ready') {
    // SE7: the section stays while its status loads or after it failed, with Retry.
    return (
      <section className="settings-section" aria-label="Syncing while devices sleep">
        <h2>Syncing While Devices Sleep</h2>
        <LoadStateNotice state={state} what="the background sync status" onRetry={retry} />
      </section>
    )
  }
  const status = state.value

  const nameFor = (deviceId: string) =>
    peers.find((peer) => peer.deviceId === deviceId)?.name
    ?? status.push.devices.find((device) => device.deviceId === deviceId)?.deviceName
    ?? deviceId

  const run = async (action: () => Promise<LanBackgroundSyncStatus> | undefined, success?: string) => {
    setMessage(null)
    try {
      const next = await action()
      if (next) setStatus(next)
      if (success) setMessage({ text: success, error: false })
      return next
    } catch (error) {
      setMessage({ text: errorMessage(error), error: true })
      return undefined
    }
  }

  // Opt-ins flip at once (a controlled checkbox would otherwise snap back until main
  // answers); main's status then confirms, or the error restores the previous value.
  const toggle = async (key: 'stayAwakeOnPower' | 'openAtLogin', next: boolean, action: () => Promise<LanBackgroundSyncStatus> | undefined) => {
    const previous = status
    setStatus({ ...status, [key]: next })
    const confirmed = await run(action)
    if (!confirmed) setStatus(previous)
  }

  const importKey = async () => {
    const next = await run(() => api?.importApnsKey?.({ keyId: keyIdDraft, teamId: teamIdDraft }))
    if (next?.push.configured) {
      setKeyIdDraft('')
      setTeamIdDraft('')
    }
  }

  const testPush = async (deviceId: string) => {
    try {
      return await api?.testApnsPush?.(deviceId)
    } catch (error) {
      setMessage({ text: errorMessage(error), error: true })
      return undefined
    }
  }

  const checkProxy = async () => {
    setChecking(true)
    try {
      await run(() => api?.checkSleepProxy?.())
    } finally {
      setChecking(false)
    }
  }

  return (
    <section className="settings-section" aria-label="Syncing while devices sleep">
      <div>
        <h2>Syncing While Devices Sleep</h2>
        <p>
          Poutine keeps syncing from the menu bar with no window open, syncs the moment this Mac wakes or unlocks,
          and holds off idle sleep for up to 5 minutes while a paired device is missing your latest changes.
          Closing the lid or choosing Sleep always sleeps.
        </p>
        <InlineNotice live>{powerStatusLine(status.power, nameFor)}</InlineNotice>
      </div>
      <div className="settings-inline-section">
        <SettingsToggleRow
          title="Stay awake on power"
          description="While this Mac is plugged in, it never idle-sleeps, so your iPhone and iPad can always reach it. The display can still sleep. This uses more energy; it pauses automatically on battery."
          checked={status.stayAwakeOnPower}
          onChange={(next) => { void toggle('stayAwakeOnPower', next, () => api?.setLanStayAwakeOnPower?.(next)) }}
        />
        {status.openAtLoginAvailable ? (
          <SettingsToggleRow
            title="Open Poutine at login"
            description="Starts Poutine when you log in so it syncs in the background from the menu bar."
            checked={status.openAtLogin}
            onChange={(next) => { void toggle('openAtLogin', next, () => api?.setLanOpenAtLogin?.(next)) }}
          />
        ) : null}
      </div>
      <div className="settings-inline-section settings-api-key-row">
        <h3>Wake iPhone and iPad (silent push)</h3>
        <small className="settings-muted">
          When your iPhone or iPad is missing changes and isn't connected, this Mac sends it a silent push so it syncs in
          the background. It needs your APNs auth key (.p8) from the Apple Developer portal (Keys → Apple Push
          Notifications service). Apple limits background pushes; Low Power Mode or force-quitting the app stops them.
        </small>
        {status.push.configured ? (
          <div className="settings-api-key-controls">
            <small className="settings-muted">Key {status.push.keyId} · Team {status.push.teamId} — stored in this Mac’s keychain.</small>
            <TextButton variant="danger" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => void run(() => api?.removeApnsKey?.())}>
              Remove Key
            </TextButton>
          </div>
        ) : (
          <div className="settings-api-key-controls">
            <label className="settings-field settings-labelled-field">
              <span>APNs Key ID (10 characters)</span>
              <input
                aria-label="APNs Key ID"
                className="settings-text-input"
                type="text"
                autoComplete="off"
                placeholder="Key ID"
                value={keyIdDraft}
                onChange={(event) => setKeyIdDraft(event.currentTarget.value)}
              />
            </label>
            <label className="settings-field settings-labelled-field">
              <span>Apple Team ID (10 characters)</span>
              <input
                aria-label="Apple Team ID"
                className="settings-text-input"
                type="text"
                autoComplete="off"
                placeholder="Team ID"
                value={teamIdDraft}
                onChange={(event) => setTeamIdDraft(event.currentTarget.value)}
              />
            </label>
            <TextButton icon={<KeyRound size={14} aria-hidden="true" />} disabled={!keyIdDraft.trim() || !teamIdDraft.trim()} onClick={() => void importKey()}>
              Import .p8 key…
            </TextButton>
          </div>
        )}
        {status.push.devices.length > 0 ? (
          <ol className="mlx-model-list" aria-label="Devices this Mac can wake">
            {status.push.devices.map((device) => <PushDeviceRow key={device.deviceId} device={device} onTest={testPush} />)}
          </ol>
        ) : (
          <small className="settings-muted">No iPhone or iPad has shared a push token yet — open Poutine on it once while it's on the same network as this Mac.</small>
        )}
      </div>
      <div className="settings-inline-section">
        <h3>Wake this Mac from iPhone</h3>
        <small className="settings-muted">
          An iPhone can wake this Mac with Wake-on-LAN when the Mac is on Ethernet and “Wake for network access” is on
          (System Settings → Battery → Options, or Energy on a desktop Mac). A Mac on Wi-Fi usually can't be woken this way.
          A Bonjour sleep proxy on your network (an Apple TV, HomePod, or a Raspberry Pi running one) keeps a sleeping Mac
          reachable and wakes it when your iPhone connects.
        </small>
        <div className="settings-action-list">
          <TextButton variant="subtle" icon={<Radar size={14} aria-hidden="true" />} disabled={checking} aria-label="Check for a sleep proxy" onClick={() => void checkProxy()}>
            {checking ? 'Checking…' : 'Check'}
          </TextButton>
        </div>
        <small className="settings-muted">{sleepProxyLine(status.sleepProxy)}</small>
      </div>
      {message ? <StatusLine error={message.error}>{message.text}</StatusLine> : null}
    </section>
  )
}
