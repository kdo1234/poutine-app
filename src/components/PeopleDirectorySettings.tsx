import { useEffect, useState } from 'react'
import { Check, KeyRound, Save, Search, Trash2 } from 'lucide-react'
import { finishFieldUndoSession } from '../app/fieldUndoSession'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import {
  defaultPeopleDirectoryConfig,
  parsePeopleDirectoryConfig,
  peopleDirectoryOrigin,
  type PeopleDirectoryConfig,
  type PeopleDirectoryMappingKey,
} from '../domain/peopleDirectoryConfig'
import type { PeopleDirectoryFields } from '../domain/peopleDirectoryMapping'
import type { PeopleDirectoryTokenStatus } from '../domain/peopleDirectoryWire'
import {
  createPeopleDirectoryClient,
  getPeopleDirectoryTokenStatus,
  loadPeopleDirectoryConfig,
  peopleDirectoryAvailable,
  removePeopleDirectoryToken,
  savePeopleDirectoryConfig,
  savePeopleDirectoryToken,
} from '../services/peopleDirectory'
import { askPeopleDirectoryConsent, peopleDirectoryConsented, revokePeopleDirectoryConsent } from '../services/consentStore'
import { consentWords } from '../domain/consents'
import { loadVaultSettings, vaultSettingsKeyFor } from '../services/vaultSettings'
import { logRuntimeError } from '../services/logger'
import { platformApi } from '../platform/platformApi'
import { TextButton } from './TextButton'
import { SettingsToggleRow, StatusLine } from './FormAtoms'
import { TextareaInput } from './TextareaInput'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { errorMessageOr } from '../domain/errors.ts'
import { markdownTextLines } from '../domain/markdownLineEndings'

type Draft = {
  enabled: boolean
  urlTemplate: string
  headers: string
  authHeader: string
  authScheme: string
  timeoutSeconds: string
  cacheMinutes: string
  mapping: Partial<Record<PeopleDirectoryMappingKey, string>>
}

type Message = { text: string; error: boolean } | null
type TestResult = { fields: PeopleDirectoryFields; notes: string[] } | null

const mappingRows: Array<{ key: PeopleDirectoryMappingKey; label: string; placeholder: string }> = [
  { key: 'root', label: 'Response root', placeholder: 'results[0]' },
  { key: 'name', label: 'Full name', placeholder: 'displayName' },
  { key: 'firstName', label: 'First name', placeholder: 'name.first' },
  { key: 'lastName', label: 'Last name', placeholder: 'name.last' },
  { key: 'jobTitle', label: 'Title', placeholder: 'title' },
  { key: 'organization', label: 'Organization', placeholder: 'company.name' },
  { key: 'phone', label: 'Phone', placeholder: 'phones[*].number' },
  { key: 'photoUrl', label: 'Photo URL', placeholder: 'avatarUrl' },
  { key: 'externalId', label: 'External ID', placeholder: 'id' },
]

const fieldLabels: Array<[keyof PeopleDirectoryFields, string]> = [
  ['firstName', 'First name'],
  ['lastName', 'Last name'],
  ['jobTitle', 'Title'],
  ['organization', 'Organization'],
  ['phones', 'Phone'],
  ['photoUrl', 'Photo URL'],
  ['externalId', 'External ID'],
]

function draftFromConfig(config: PeopleDirectoryConfig): Draft {
  return {
    enabled: config.enabled,
    urlTemplate: config.urlTemplate,
    headers: Object.entries(config.headers).map(([name, value]) => `${name}: ${value}`).join('\n'),
    authHeader: config.auth.header,
    authScheme: config.auth.scheme,
    timeoutSeconds: String(config.timeoutMs / 1000),
    cacheMinutes: String(config.cacheMinutes),
    mapping: { ...config.mapping },
  }
}

function configFromDraft(draft: Draft) {
  const headers: Record<string, string> = {}
  const errors: string[] = []
  for (const line of markdownTextLines(draft.headers).map((item) => item.trim()).filter(Boolean)) {
    const colon = line.indexOf(':')
    if (colon <= 0) errors.push(`Header line "${line}" needs the form "Name: value".`)
    else headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
  }
  const parsed = parsePeopleDirectoryConfig({
    enabled: draft.enabled,
    urlTemplate: draft.urlTemplate,
    method: 'GET',
    headers,
    auth: { header: draft.authHeader, scheme: draft.authScheme },
    timeoutMs: Math.round(Number(draft.timeoutSeconds) * 1000) || undefined,
    cacheMinutes: draft.cacheMinutes.trim() === '' ? undefined : Number(draft.cacheMinutes),
    mapping: draft.mapping,
  })
  return { config: parsed.config, errors: [...errors, ...parsed.errors] }
}

function hostOf(origin: string) {
  try {
    return new URL(origin).host
  } catch {
    // best-effort: an origin that is not a URL is shown as typed
    return origin
  }
}

/**
 * Settings → People directory (PHASES-1-9-PLAN.md H2). The URL template,
 * headers and field mapping are vault settings (`settings/people-directory.yaml`,
 * synced); the token and the consent to send email addresses to the host are
 * this device's own. "Test Lookup" shows the mapped result and writes nothing.
 * Lookups otherwise happen only when an email is entered for a person.
 */
export function PeopleDirectorySettings({ vaultPath, workspaceReady }: { vaultPath: string; workspaceReady: boolean }) {
  const available = peopleDirectoryAvailable() && workspaceReady && Boolean(vaultPath) && vaultPath !== noVaultSelectedLabel
  const [vaultKey, setVaultKey] = useState('')
  const [saved, setSaved] = useState<PeopleDirectoryConfig>(defaultPeopleDirectoryConfig)
  const [draft, setDraft] = useState<Draft>(() => draftFromConfig(defaultPeopleDirectoryConfig))
  const [loaded, setLoaded] = useState(false)
  /** The file could not be read or parsed: nothing here may save over it. */
  const [saveBlocked, setSaveBlocked] = useState(false)
  const [configMessage, setConfigMessage] = useState<Message>(null)
  const [token, setToken] = useState<PeopleDirectoryTokenStatus>({ saved: false })
  const [tokenDraft, setTokenDraft] = useState('')
  const [tokenMessage, setTokenMessage] = useState<Message>(null)
  const [consented, setConsented] = useState(false)
  const [testEmail, setTestEmail] = useState('')
  const [testing, setTesting] = useState(false)
  const [testMessage, setTestMessage] = useState<Message>(null)
  const [testResult, setTestResult] = useState<TestResult>(null)

  const savedOrigin = peopleDirectoryOrigin(saved.urlTemplate)

  useEffect(() => {
    if (!available) return
    let cancelled = false
    void (async () => {
      const settings = await loadVaultSettings(vaultPath).catch((error: unknown) => { logRuntimeError('settings.people_directory_vault_read_failed', error); return {} })
      const key = vaultSettingsKeyFor(settings, vaultPath)
      const { config, errors, blocked } = await loadPeopleDirectoryConfig(vaultPath)
      const tokenStatus = await getPeopleDirectoryTokenStatus(key)
      const allowed = await peopleDirectoryConsented(key, peopleDirectoryOrigin(config.urlTemplate))
      if (cancelled) return
      setVaultKey(key)
      setSaved(config)
      setDraft(draftFromConfig(config))
      setToken(tokenStatus)
      setConsented(allowed)
      setConfigMessage(errors.length > 0 ? { text: errors.join(' '), error: true } : null)
      setSaveBlocked(Boolean(blocked))
      setLoaded(true)
    })()
    return () => { cancelled = true }
  }, [available, vaultPath])

  if (!available) return null

  const patchDraft = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }))
    setConfigMessage(null)
  }

  const saveConfig = async (): Promise<PeopleDirectoryConfig | null> => {
    if (saveBlocked) {
      setConfigMessage({ text: 'Unable to read settings/people-directory.yaml: fix the file first. It was not overwritten.', error: true })
      return null
    }
    const { config, errors } = configFromDraft(draft)
    if (errors.length > 0) {
      setConfigMessage({ text: errors.join(' '), error: true })
      return null
    }
    try {
      await savePeopleDirectoryConfig(vaultPath, config)
    } catch (error) {
      setConfigMessage({ text: errorMessageOr(error, 'Unable to save the directory settings.'), error: true })
      return null
    }
    setSaved(config)
    setDraft(draftFromConfig(config))
    setConsented(await peopleDirectoryConsented(vaultKey, peopleDirectoryOrigin(config.urlTemplate)))
    setConfigMessage({ text: 'Saved to this vault (syncs to your other devices).', error: false })
    return config
  }

  const askConsent = async (origin: string) => {
    if (!(await askPeopleDirectoryConsent(vaultKey, origin))) return false
    setConsented(true)
    return true
  }

  const runTest = async () => {
    setTestResult(null)
    setTestMessage(null)
    const dirty = JSON.stringify(configFromDraft(draft).config) !== JSON.stringify(saved)
    const config = dirty ? await saveConfig() : saved
    if (!config) return
    const origin = peopleDirectoryOrigin(config.urlTemplate)
    if (!origin) {
      setTestMessage({ text: 'Enter a directory URL first.', error: true })
      return
    }
    if (!(await peopleDirectoryConsented(vaultKey, origin)) && !(await askConsent(origin))) {
      setTestMessage({ text: consentWords['people-directory'].testRefused(hostOf(origin)), error: true })
      return
    }
    setTesting(true)
    const api = platformApi()
    const client = createPeopleDirectoryClient({
      transport: api?.peopleDirectoryLookup ? (request) => api.peopleDirectoryLookup!(request) : null,
      consented: peopleDirectoryConsented,
    })
    // A test runs even while lookups are switched off for the vault.
    const outcome = await client.lookup({ vaultKey, vaultRoot: vaultPath, email: testEmail, config: { ...config, enabled: true, cacheMinutes: 0 } })
    setTesting(false)
    if (outcome.kind === 'failed') setTestMessage({ text: outcome.message, error: true })
    else if (outcome.kind === 'not-found') setTestMessage({ text: `${hostOf(origin)} has no entry for this email.`, error: false })
    else {
      setTestResult({ fields: outcome.fields, notes: outcome.mappingErrors })
      setTestMessage({ text: `Mapped from ${hostOf(outcome.origin)}.`, error: false })
    }
  }

  const saveToken = async () => {
    try {
      const { origin } = await savePeopleDirectoryToken({ vaultKey, vaultRoot: vaultPath, origin: savedOrigin, token: tokenDraft })
      setToken({ saved: true, origin })
      setTokenDraft('')
      setTokenMessage({ text: `Token saved on this device for ${hostOf(origin)}.`, error: false })
    } catch (error) {
      setTokenMessage({ text: errorMessageOr(error, 'Unable to save the token.'), error: true })
    }
  }

  const removeToken = async () => {
    await removePeopleDirectoryToken(vaultKey)
    setToken({ saved: false })
    setTokenMessage({ text: 'Token removed from this device.', error: false })
  }

  const tokenMismatch = token.saved && Boolean(savedOrigin) && token.origin !== savedOrigin

  const revokeConsent = async () => {
    try {
      await revokePeopleDirectoryConsent(vaultKey)
      setConsented(false)
    } catch (error) {
      reportUiPromiseFailure(error)
    }
  }

  return (
    // Leaving any field here ends the open field-edit session, as in every other field input.
    <section className="settings-section people-directory-settings" onBlur={() => finishFieldUndoSession()}>
      <div>
        <h2>People directory</h2>
        <p>
          Fill in a person&apos;s name, title, organization and phone from your own directory service when you enter their email.
          Poutine calls it only when an email is entered — never in the background. Fields it fills are read-only on the person.
        </p>
      </div>
      <div className="settings-inline-section">
        <SettingsToggleRow
          title="Look people up when an email is entered"
          description={consentWords['people-directory'].perDevice}
          checked={draft.enabled}
          disabled={!loaded}
          onChange={(checked) => patchDraft({ enabled: checked })}
        />
      </div>
      <div className="settings-inline-section">
        <h3>Directory URL</h3>
        <small className="settings-muted">GET request; {'{email}'} is replaced by the address. https is required unless the host is this device or on your local network.</small>
        <input
          aria-label="Directory URL"
          className="settings-text-input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://…"
          value={draft.urlTemplate}
          disabled={!loaded}
          onChange={(event) => patchDraft({ urlTemplate: event.currentTarget.value })}
        />
      </div>
      <div className="settings-inline-section">
        <h3>Request headers</h3>
        <small className="settings-muted">One &quot;Name: value&quot; per line. Not for secrets — they sync with the vault; save the token below instead.</small>
        <TextareaInput
          label="Request headers"
          className="people-directory-headers"
          textareaClassName="textarea-control-input people-directory-headers-input"
          rows={2}
          spellCheck={false}
          placeholder="Accept: application/json"
          value={draft.headers}
          disabled={!loaded}
          onChange={(headers) => patchDraft({ headers })}
        />
        <div className="people-directory-grid">
          <label>
            <small>Token header</small>
            <input aria-label="Token header" className="settings-text-input" type="text" autoComplete="off" spellCheck={false} value={draft.authHeader} disabled={!loaded} onChange={(event) => patchDraft({ authHeader: event.currentTarget.value })} />
          </label>
          <label>
            <small>Token scheme</small>
            <input aria-label="Token scheme" className="settings-text-input" type="text" autoComplete="off" spellCheck={false} placeholder="(none)" value={draft.authScheme} disabled={!loaded} onChange={(event) => patchDraft({ authScheme: event.currentTarget.value })} />
          </label>
          <label>
            <small>Timeout (seconds)</small>
            <input aria-label="Timeout (seconds)" className="settings-text-input" type="number" min={1} max={30} value={draft.timeoutSeconds} disabled={!loaded} onChange={(event) => patchDraft({ timeoutSeconds: event.currentTarget.value })} />
          </label>
          <label>
            <small>Reuse answers for (minutes)</small>
            <input aria-label="Reuse answers for (minutes)" className="settings-text-input" type="number" min={0} value={draft.cacheMinutes} disabled={!loaded} onChange={(event) => patchDraft({ cacheMinutes: event.currentTarget.value })} />
          </label>
        </div>
      </div>
      <div className="settings-inline-section">
        <h3>Field mapping</h3>
        <small className="settings-muted">Paths into the JSON answer: a.b, a[0], a[*].b, [&quot;odd key&quot;]; separate alternatives with |. Leave a field empty to skip it.</small>
        <div className="people-directory-grid">
          {mappingRows.map((row) => (
            <label key={row.key}>
              <small>{row.label}</small>
              <input
                aria-label={row.label}
                className="settings-text-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder={row.placeholder}
                value={draft.mapping[row.key] ?? ''}
                disabled={!loaded}
                onChange={(event) => patchDraft({ mapping: { ...draft.mapping, [row.key]: event.currentTarget.value } })}
              />
            </label>
          ))}
        </div>
        <div className="settings-api-key-controls">
          <TextButton icon={<Save size={14} />} disabled={!loaded || saveBlocked} onClick={() => void saveConfig()}>Save directory settings</TextButton>
        </div>
        {configMessage ? <StatusLine error={configMessage.error}>{configMessage.text}</StatusLine> : null}
      </div>
      <div className="settings-inline-section settings-api-key-row">
        <h3>Token on this device</h3>
        <small className="settings-muted">
          {token.saved && !tokenMismatch && token.origin ? `A token is saved on this device for ${hostOf(token.origin)}.` : null}
          {tokenMismatch && token.origin ? `The saved token belongs to ${hostOf(token.origin)}, not the current URL — save it again.` : null}
          {!token.saved ? 'Optional. Stored in this device’s secure storage, sent only to the configured host, never synced.' : null}
        </small>
        <div className="settings-api-key-controls">
          <input
            aria-label="Directory token"
            className="settings-text-input"
            type="password"
            autoComplete="off"
            placeholder={token.saved ? 'Replace token' : 'Token'}
            value={tokenDraft}
            disabled={!loaded}
            onChange={(event) => { setTokenDraft(event.currentTarget.value); setTokenMessage(null) }}
          />
          <TextButton icon={token.saved ? <Check size={14} /> : <KeyRound size={14} />} disabled={!tokenDraft.trim() || !savedOrigin} onClick={() => void saveToken()}>
            Save Token
          </TextButton>
          {token.saved ? <TextButton variant="danger" icon={<Trash2 size={14} />} onClick={() => void removeToken()}>Remove</TextButton> : null}
        </div>
        {tokenMessage ? <StatusLine error={tokenMessage.error}>{tokenMessage.text}</StatusLine> : null}
      </div>
      <div className="settings-inline-section">
        <h3>Test Lookup</h3>
        {savedOrigin ? (
          <small className="settings-muted">
            {consented ? consentWords['people-directory'].granted(hostOf(savedOrigin)) : consentWords['people-directory'].notGranted(hostOf(savedOrigin))}
            {consented ? <> <TextButton variant="subtle" onClick={() => void revokeConsent()}>Revoke</TextButton></> : null}
          </small>
        ) : null}
        <div className="settings-api-key-controls">
          <input
            aria-label="Test email"
            className="settings-text-input"
            type="email"
            autoComplete="off"
            placeholder="Email address"
            value={testEmail}
            disabled={!loaded}
            onChange={(event) => setTestEmail(event.currentTarget.value)}
          />
          <TextButton icon={<Search size={14} />} disabled={!loaded || testing || !testEmail.trim()} onClick={() => void runTest()}>
            Test Lookup
          </TextButton>
        </div>
        {testMessage ? <StatusLine error={testMessage.error}>{testMessage.text}</StatusLine> : null}
        {testResult ? (
          <dl className="people-directory-result">
            {fieldLabels.filter(([key]) => testResult.fields[key] !== undefined).map(([key, label]) => {
              const value = testResult.fields[key]
              return (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{Array.isArray(value) ? value.join(', ') : value}</dd>
                </div>
              )
            })}
          </dl>
        ) : null}
        {testResult?.notes.map((note) => <StatusLine key={note} error>{note}</StatusLine>)}
      </div>
    </section>
  )
}
