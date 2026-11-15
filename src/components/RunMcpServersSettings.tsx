import { useState } from 'react'
import { KeyRound, LogIn, Plus, Trash2 } from 'lucide-react'
import {
  emptyRunMcpServerDraft,
  poutineRunMcpServerName,
  runMcpCredentialFailureMessage,
  runMcpServerFromDraft,
  runMcpServerSummary,
  runMcpServersFromSettings,
  withoutRunMcpServer,
  withPoutineRunMcpServer,
  withRunMcpServer,
  type RunMcpServer,
  type RunMcpServerCredentialResult,
  type RunMcpServerCredentialStatus,
  type RunMcpServerDraft,
} from '../domain/runMcpServers'
import { platformApi, corePlatformApi, platformCapability } from '../platform/platformApi'
import { useLatestAsync } from '../app/useLatestAsync'
import { Pill, RadioGroup, SettingsToggleRow, StatusLine } from './FormAtoms'
import { LoadStateNotice } from './LoadStateNotice'
import { TextButton } from './TextButton'
import { TextareaInput } from './TextareaInput'
import { errorMessageOr } from '../domain/errors.ts'

type Message = { text: string; error: boolean } | null

const kindOptions = [
  { value: 'command', label: 'Command' },
  { value: 'url', label: 'Address' },
] as const

async function loadServers(): Promise<RunMcpServer[]> {
  const parsed = runMcpServersFromSettings(await corePlatformApi()?.readAppSettings())
  if (!parsed.ok) throw new Error(parsed.reason)
  return parsed.servers
}

async function loadCredentials(name: string): Promise<RunMcpServerCredentialStatus> {
  const result = await platformCapability('codingAgentSandbox')?.runMcpServerCredentials(name)
  if (!result?.ok) throw new Error(result ? runMcpCredentialFailureMessage(result) : 'Unable to read the sign-in state.')
  return result.status
}

function credentialSummary(status: RunMcpServerCredentialStatus): string {
  const parts = [
    ...(status.signedIn ? ['Signed in'] : []),
    ...(status.headerNames.length > 0 ? [`Headers: ${status.headerNames.join(', ')}`] : []),
  ]
  return parts.length > 0 ? `${parts.join('. ')}.` : 'No sign-in or headers saved.'
}

/**
 * Settings → MCP servers for Poutine runs (SEC-10; ownership in
 * docs/ui-component-strategy.md "Coding-Agent MCP Servers Settings"). The
 * exact server list every Claude Code, GitHub Copilot and OpenAI Codex run
 * gets; the user's own servers from those CLIs are switched off for the run.
 * Main stores each change after its own native confirmation, so this page
 * never writes the setting itself. Desktop only: renders nothing without the bridge.
 */
export function RunMcpServersSettings() {
  const api = platformApi()
  const available = Boolean(api?.setRunMcpServers && api.readAppSettings)
  const loaded = useLatestAsync(available ? loadServers : null, [available])
  if (!available) return null
  if (loaded.state.phase !== 'ready') {
    return (
      <section className="settings-section" aria-label="MCP servers for Poutine runs">
        <h2>MCP servers for Poutine runs</h2>
        <LoadStateNotice state={loaded.state} what="the MCP server list" onRetry={loaded.retry} />
      </section>
    )
  }
  return <RunMcpServersForm initial={loaded.state.value} />
}

function RunMcpServersForm({ initial }: { initial: RunMcpServer[] }) {
  const [servers, setServers] = useState(initial)
  const [draft, setDraft] = useState<RunMcpServerDraft>(emptyRunMcpServerDraft)
  const [message, setMessage] = useState<Message>(null)
  const [saving, setSaving] = useState(false)

  const save = async (next: RunMcpServer[], done?: string): Promise<boolean> => {
    setSaving(true)
    try {
      const result = await platformCapability('codingAgentSandbox')?.setRunMcpServers(next)
      if (!result?.ok) {
        setMessage({ text: result ? 'That change is not allowed.' : 'Unable to save the list.', error: true })
        return false
      }
      setServers(result.servers)
      setMessage(done ? { text: done, error: false } : null)
      return true
    } catch (error) {
      setMessage({ text: errorMessageOr(error, 'Unable to save the list.'), error: true })
      return false
    } finally {
      setSaving(false)
    }
  }

  const add = async () => {
    const parsed = runMcpServerFromDraft(draft)
    if (!parsed.ok) {
      setMessage({ text: parsed.reason, error: true })
      return
    }
    if (await save(withRunMcpServer(servers, parsed.server), `${parsed.server.name} added.`)) setDraft(emptyRunMcpServerDraft)
  }

  const added = servers.filter((server) => server.kind !== 'poutine')
  return (
    <section className="settings-section" aria-labelledby="settings-run-mcp-heading">
      <div>
        <h2 id="settings-run-mcp-heading">MCP servers for Poutine runs</h2>
        <p>
          Every Claude Code, GitHub Copilot and OpenAI Codex run Poutine starts gets exactly these servers, and Poutine starts
          each one you add itself. Your own MCP servers and plugins in Copilot and Codex are switched off for the run, and a run
          stops if any other server is on. Poutine asks before a server is added.
        </p>
      </div>
      <div className="settings-inline-section">
        <SettingsToggleRow
          title="Poutine's chat tools"
          description="Search and edit this vault. A write still waits for your approval."
          checked={servers.some((server) => server.kind === 'poutine')}
          disabled={saving}
          onChange={(on) => void save(withPoutineRunMcpServer(servers, on))}
        />
      </div>
      {added.length > 0 ? (
        <ul className="settings-action-list" aria-label="Added MCP servers">
          {added.map((server) => (
            <li key={server.name} className="mlx-model-row">
              <div className="mlx-model-info">
                <strong className="mlx-model-name">{server.name}</strong>
                <span className="on-device-model-pills">
                  <Pill className="on-device-model-pill">{server.kind === 'url' ? 'Address' : 'Command'}</Pill>
                </span>
                <small className="settings-muted">{runMcpServerSummary(server)}</small>
                {server.kind === 'url' ? <RunMcpServerCredentials name={server.name} /> : null}
                <SettingsToggleRow
                  title="Trusted"
                  description={`Run ${server.name}'s tools without asking.`}
                  checked={server.trusted}
                  disabled={saving}
                  onChange={(trusted) => void save(withRunMcpServer(servers, { ...server, trusted }))}
                />
              </div>
              <div className="mlx-model-actions">
                <TextButton
                  variant="danger"
                  icon={<Trash2 size={14} aria-hidden="true" />}
                  disabled={saving}
                  aria-label={`Remove ${server.name}`}
                  onClick={() => void save(withoutRunMcpServer(servers, server.name), `${server.name} removed.`)}
                >
                  Remove
                </TextButton>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="model-settings-stack">
        <h3>Add a server</h3>
        <input
          aria-label="Server name"
          className="settings-text-input"
          type="text"
          autoComplete="off"
          placeholder={`Name (not ${poutineRunMcpServerName})`}
          value={draft.name}
          onChange={(event) => { setDraft({ ...draft, name: event.currentTarget.value }); setMessage(null) }}
        />
        <RadioGroup
          className="backend-options theme-options"
          optionClassName="backend-option"
          label="How the run reaches the server"
          name="run-mcp-server-kind"
          value={draft.kind}
          options={kindOptions}
          onChange={(kind) => setDraft({ ...draft, kind })}
        />
        {draft.kind === 'url' ? (
          <input
            aria-label="Server address"
            className="settings-text-input"
            type="url"
            autoComplete="off"
            placeholder="https://example.com/mcp"
            value={draft.url}
            onChange={(event) => { setDraft({ ...draft, url: event.currentTarget.value }); setMessage(null) }}
          />
        ) : (
          <>
            <input
              aria-label="Server command"
              className="settings-text-input"
              type="text"
              autoComplete="off"
              placeholder="Command, e.g. npx"
              value={draft.command}
              onChange={(event) => { setDraft({ ...draft, command: event.currentTarget.value }); setMessage(null) }}
            />
            <TextareaInput
              label="Server arguments, one per line"
              placeholder="Arguments, one per line"
              value={draft.args}
              onChange={(args) => setDraft({ ...draft, args })}
            />
          </>
        )}
        <SettingsToggleRow
          title="Trusted"
          description="Run this server's tools without asking first."
          checked={draft.trusted}
          onChange={(trusted) => setDraft({ ...draft, trusted })}
        />
        <div className="settings-api-key-controls">
          <TextButton icon={<Plus size={14} aria-hidden="true" />} disabled={saving || !draft.name.trim()} onClick={() => void add()}>
            Add server
          </TextButton>
        </div>
        {message ? <StatusLine error={message.error}>{message.text}</StatusLine> : null}
      </div>
    </section>
  )
}

/**
 * One address server's sign-in and saved headers. Main keeps the values; this
 * row only sees which header names are saved and whether a sign-in is.
 */
function RunMcpServerCredentials({ name }: { name: string }) {
  const loaded = useLatestAsync(() => loadCredentials(name), [name])
  const [changed, setChanged] = useState<RunMcpServerCredentialStatus | null>(null)
  const [header, setHeader] = useState('Authorization')
  const [value, setValue] = useState('')
  const [clientId, setClientId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message>(null)

  const act = async (call: () => Promise<RunMcpServerCredentialResult | undefined>, done: string) => {
    setBusy(true)
    try {
      const result = await call()
      if (!result?.ok) {
        setMessage({ text: result ? runMcpCredentialFailureMessage(result) : 'Unable to change the sign-in.', error: true })
        return
      }
      setChanged(result.status)
      setMessage({ text: done, error: false })
      setValue('')
    } catch (error) {
      setMessage({ text: errorMessageOr(error, 'Unable to change the sign-in.'), error: true })
    } finally {
      setBusy(false)
    }
  }

  if (!changed && loaded.state.phase !== 'ready') return <LoadStateNotice state={loaded.state} what={`${name}'s sign-in`} onRetry={loaded.retry} />
  const status = changed ?? (loaded.state.phase === 'ready' ? loaded.state.value : { headerNames: [], signedIn: false })
  const saved = status.signedIn || status.headerNames.length > 0
  return (
    <div className="model-settings-stack" aria-label={`${name} sign-in and headers`}>
      <small className="settings-muted">{credentialSummary(status)}</small>
      <div className="settings-inline-section">
        <input
          aria-label={`${name} client id`}
          className="settings-text-input"
          type="text"
          autoComplete="off"
          placeholder="Client id (optional)"
          value={clientId}
          onChange={(event) => { setClientId(event.currentTarget.value); setMessage(null) }}
        />
        <TextButton icon={<LogIn data-directional size={14} aria-hidden="true" />} disabled={busy} onClick={() => void act(() => platformCapability('codingAgentSandbox')?.signInRunMcpServer(name, clientId) ?? Promise.resolve(undefined), `Signed in to ${name}.`)}>
          Sign in
        </TextButton>
        {saved ? (
          <TextButton variant="danger" disabled={busy} onClick={() => void act(() => platformCapability('codingAgentSandbox')?.forgetRunMcpServerCredentials(name) ?? Promise.resolve(undefined), `${name}'s sign-in and headers are forgotten.`)}>
            Forget sign-in and headers
          </TextButton>
        ) : null}
      </div>
      <div className="settings-inline-section">
        <input
          aria-label={`${name} header name`}
          className="settings-text-input"
          type="text"
          autoComplete="off"
          placeholder="Header, e.g. Authorization"
          value={header}
          onChange={(event) => { setHeader(event.currentTarget.value); setMessage(null) }}
        />
        <input
          aria-label={`${name} header value`}
          className="settings-text-input"
          type="password"
          autoComplete="off"
          placeholder="Value, e.g. Bearer …"
          value={value}
          onChange={(event) => { setValue(event.currentTarget.value); setMessage(null) }}
        />
        <TextButton icon={<KeyRound size={14} aria-hidden="true" />} disabled={busy || !header.trim() || !value.trim()} onClick={() => void act(() => platformCapability('codingAgentSandbox')?.saveRunMcpServerHeader(name, header, value) ?? Promise.resolve(undefined), `${header.trim()} saved.`)}>
          Save header
        </TextButton>
      </div>
      {message ? <StatusLine error={message.error}>{message.text}</StatusLine> : null}
    </div>
  )
}
