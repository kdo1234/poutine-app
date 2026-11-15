import { useConsents } from '../app/useConsents'
import { consentWords } from '../domain/consents'
import { setBrowserHistoryConsent } from '../services/consentStore'
import { SettingsToggleRow } from './FormAtoms'

/**
 * Settings section for the query_browser_history chat tool's consent (B7,
 * docs/in-app-browser-design.md). Off by default — browsing history must
 * never reach a model without this explicit opt-in. Reads and writes through
 * the consent store, so the toggle takes effect immediately for the rest of
 * the running app (the tool wiring reads the same store).
 */
export function BrowserHistoryToolSettings() {
  const consentGranted = useConsents().browserHistory
  const words = consentWords['browser-history']

  return (
    <section className="settings-section">
      <div>
        <h2>{words.heading}</h2>
        <p>{words.intro}</p>
      </div>
      <div className="settings-inline-section">
        <SettingsToggleRow
          title={words.toggle}
          description={words.toggleDetail}
          checked={consentGranted}
          onChange={setBrowserHistoryConsent}
        />
      </div>
    </section>
  )
}
