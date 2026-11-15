import { useAppSetting } from '../app/useAppSetting'
import { pairedOllamaRunningState } from '../domain/componentStatus'
import type { PairedOllamaDeviceRow } from '../app/remoteOllamaModels'
import { lanOllamaEnabledStore } from '../services/appPreferenceStores'
import { Pill, SettingsToggleRow } from './FormAtoms'

/**
 * Settings › Paired Mac Ollama (iPhone/iPad, decision 8): the switch for using the models a paired
 * Mac shares from its Ollama over the encrypted LAN link, and which paired devices share now.
 * The state words come from the component status model (src/domain/componentStatus.ts).
 */
export function LanOllamaSettings({ devices }: { devices: PairedOllamaDeviceRow[] }) {
  const enabled = useAppSetting(lanOllamaEnabledStore)
  const summary = pairedOllamaRunningState({ enabled, sharing: devices.some((device) => device.sharing), paired: devices.length })
  return (
    <section className="settings-section" aria-labelledby="settings-lan-ollama-heading">
      <h2 id="settings-lan-ollama-heading">Paired Mac Ollama</h2>
      <SettingsToggleRow
        title="Use a paired Mac's Ollama"
        description="List and use the models a paired Mac shares. Chats go to that Mac over the encrypted link on your network, and the vault stays on this device."
        checked={enabled}
        onChange={(next) => lanOllamaEnabledStore.set(next)}
      />
      <small role="status" data-testid="lan-ollama-summary">
        {summary.state === 'running' ? 'Running: a paired Mac is sharing its Ollama.' : summary.state === 'not-set-up' ? 'Off on this device.' : `Stopped: ${summary.reason ?? ''}.`}
      </small>
      {devices.length > 0 ? (
        <ul aria-label="Paired devices" className="settings-paired-ollama-list">
          {devices.map((device) => (
            <li key={device.deviceId}>
              <span>{device.name}</span> <Pill>{device.sharing ? 'Sharing Ollama' : 'Not sharing'}</Pill>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
