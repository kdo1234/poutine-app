import { useState } from 'react'
import { useDeviceClass } from '../app/deviceClassContext'
import { Check, ExternalLink, KeyRound, LogIn, LogOut } from 'lucide-react'
import { RefreshActionIcon } from './ActionIcons'
import { platformCapability } from '../platform/platformApi'
import { useLatestAsync } from '../app/useLatestAsync'
import { isImeCompositionKeyEvent } from '../app/keyboardMatch'
import { codingAgentLabel } from '../domain/codingAgentHarness'
import {
  codingAgentSignInDetail,
  codingAgentSignInSummary,
  copilotTokenHint,
  copilotTokenPageUrl,
  type CodingAgentSignInStatus,
} from '../domain/codingAgentSignIn'
import { errorMessageOr } from '../domain/errors.ts'
import { openExternalUrl } from '../services/externalUrlOpener'
import { Pill, StatusLine } from './FormAtoms'
import { LoadStateNotice } from './LoadStateNotice'
import { TextButton } from './TextButton'

type Message = { text: string; error: boolean } | null

function signInApi() {
  return platformCapability('codingAgentSandbox')
}

async function loadStatus(): Promise<CodingAgentSignInStatus[]> {
  const statuses = await signInApi()?.codingAgentSignInStatus()
  if (!statuses) throw new Error('Unable to read the coding agents’ sign-in.')
  return statuses
}

/**
 * Settings → Coding agents (ownership in docs/ui-component-strategy.md
 * "Coding-Agent Sign-in Settings"). One row per agent: its sign-in state and
 * its Sign in, token and Sign out actions. Tokens and codes go to main only
 * (electron/codingAgentSignIn.ts); main never sends one back. Desktop only:
 * renders nothing without the bridge.
 */
export function CodingAgentsSettings() {
  const available = Boolean(signInApi()?.codingAgentSignInStatus)
  const loaded = useLatestAsync(available ? loadStatus : null, [available])
  const [checking, setChecking] = useState(false)
  if (!available) return null
  const refresh = async () => {
    setChecking(true)
    try {
      loaded.set(await loadStatus())
    } catch {
      // best-effort: the rows keep the state they already show
    } finally {
      setChecking(false)
    }
  }
  return (
    <section className="settings-section" aria-labelledby="settings-coding-agents-heading">
      <div>
        <h2 id="settings-coding-agents-heading">Coding agents</h2>
        <p>
          Chat runs Claude Code, GitHub Copilot and OpenAI Codex with Poutine&apos;s tools. A token saved here stays
          encrypted on this device and goes only to that agent&apos;s runs. A login exported in the environment the app
          started from is used first.
        </p>
      </div>
      {loaded.state.phase === 'ready' ? (
        <>
          <ul className="mlx-model-list" aria-label="Coding agents">
            {loaded.state.value.map((status) => (
              <CodingAgentRow key={status.agent} status={status} onChanged={refresh} />
            ))}
          </ul>
          <div className="settings-inline-section">
            <TextButton icon={<RefreshActionIcon />} disabled={checking} onClick={() => void refresh()}>
              {checking ? 'Checking…' : 'Check again'}
            </TextButton>
          </div>
        </>
      ) : (
        <LoadStateNotice state={loaded.state} what="the coding agents' sign-in" onRetry={loaded.retry} />
      )}
    </section>
  )
}

type RowProps = { status: CodingAgentSignInStatus; onChanged: () => Promise<void> }

/** One agent's row. Its drafts, step and message are its own: nothing is shared between rows. */
function CodingAgentRow({ status, onChanged }: RowProps) {
  const label = codingAgentLabel(status.agent)
  const deviceClass = useDeviceClass()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message>(null)
  const [step, setStep] = useState<'idle' | 'opening' | 'code' | 'browser'>('idle')
  const [code, setCode] = useState('')
  const [token, setToken] = useState('')
  const [pasteToken, setPasteToken] = useState(status.agent === 'copilot')

  /** Runs one action; an answer of `{ ok: false }` is the user saying no to main's question, so nothing is shown. */
  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true)
    setMessage(null)
    try {
      const result = await work()
      if (result && typeof result === 'object' && 'ok' in result && result.ok === false) return
      setMessage({ text: done, error: false })
      await onChanged()
    } catch (error) {
      setMessage({ text: errorMessageOr(error, `Unable to change ${label}'s sign-in.`), error: true })
    } finally {
      setBusy(false)
    }
  }

  const signIn = async () => {
    setMessage(null)
    setStep(status.agent === 'codex' ? 'browser' : 'opening')
    try {
      const result = await signInApi()?.codingAgentSignIn(status.agent)
      if (result?.next === 'code') {
        setStep('code')
        return
      }
      setStep('idle')
      setMessage({ text: `${label} is signed in.`, error: false })
      await onChanged()
    } catch (error) {
      setStep('idle')
      setMessage({ text: errorMessageOr(error, `${label} did not sign in.`), error: true })
    }
  }

  // Main ends the CLI either way, so the row goes back to Sign in after an answer.
  const submitCode = () => {
    void act(async () => {
      try {
        await signInApi()?.codingAgentSignInCode(code)
      } finally {
        setCode('')
        setStep('idle')
      }
    }, `${label} is signed in.`)
  }

  const cancel = async () => {
    try {
      await signInApi()?.codingAgentCancelSignIn()
    } catch {
      // best-effort: a sign-in main already ended needs no cancel
    }
    setStep('idle')
    setCode('')
  }

  const saveToken = () => {
    if (status.agent === 'codex') return
    const agent = status.agent
    void act(async () => {
      const result = await signInApi()?.codingAgentSaveSignInToken(agent, token)
      if (result?.ok) setToken('')
      return result
    }, 'Token saved.')
  }

  const signOut = () => {
    void act(() => signInApi()?.codingAgentSignOut(status.agent) ?? Promise.resolve(), status.agent === 'copilot' ? 'Token removed.' : `${label} is signed out.`)
  }

  const canSignOut = status.agent === 'codex' ? status.state === 'signed-in' && status.via === 'cli' : status.tokenSaved
  const tokenPlaceholder = status.agent === 'copilot'
    ? (status.tokenSaved ? 'Replace the saved GitHub token' : 'Paste a GitHub token with Copilot access')
    : (status.tokenSaved ? 'Replace the saved token' : 'Paste a long-lived Claude Code token')

  return (
    <li className="mlx-model-row" aria-label={label}>
      <div className="mlx-model-info">
        <strong className="mlx-model-name">{label}</strong>
        <span className="on-device-model-pills">
          <Pill className="on-device-model-pill">{codingAgentSignInSummary(status)}</Pill>
        </span>
        <small className="settings-muted">{codingAgentSignInDetail(status, deviceClass)}</small>
        {step === 'opening' ? <small className="settings-muted">Opening the sign-in page in your browser…</small> : null}
        {step === 'browser' ? <small className="settings-muted">Finish signing in in your browser. This row updates when Codex is done.</small> : null}
        {step === 'code' ? (
          <div className="settings-inline-section">
            <input
              aria-label="Paste the code from the browser"
              className="settings-text-input"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Paste the code from the browser"
              value={code}
              onChange={(event) => { setCode(event.currentTarget.value); setMessage(null) }}
              onKeyDown={(event) => { if (isImeCompositionKeyEvent(event)) return; if (event.key === 'Enter' && code.trim()) { event.preventDefault(); submitCode() } }}
            />
            <TextButton icon={<Check size={14} aria-hidden="true" />} disabled={busy || !code.trim()} onClick={() => submitCode()}>
              Submit code
            </TextButton>
          </div>
        ) : null}
        {status.agent !== 'codex' && pasteToken ? (
          <div className="settings-inline-section">
            <input
              aria-label={status.agent === 'copilot' ? 'GitHub token' : `${label} token`}
              className="settings-text-input"
              type="password"
              autoComplete="off"
              placeholder={tokenPlaceholder}
              value={token}
              onChange={(event) => { setToken(event.currentTarget.value); setMessage(null) }}
              onKeyDown={(event) => { if (isImeCompositionKeyEvent(event)) return; if (event.key === 'Enter' && token.trim()) { event.preventDefault(); saveToken() } }}
            />
            <TextButton icon={<KeyRound size={14} aria-hidden="true" />} disabled={busy || !token.trim()} onClick={() => saveToken()}>
              Save token
            </TextButton>
          </div>
        ) : null}
        {status.agent === 'copilot' ? <small className="settings-muted">{copilotTokenHint}</small> : null}
        {message ? <StatusLine error={message.error}>{message.text}</StatusLine> : null}
      </div>
      <div className="mlx-model-actions">
        {status.agent !== 'copilot' && step === 'idle' && !(status.agent === 'codex' && canSignOut) ? (
          <TextButton icon={<LogIn data-directional size={14} aria-hidden="true" />} disabled={busy} onClick={() => void signIn()}>
            Sign in
          </TextButton>
        ) : null}
        {step !== 'idle' ? (
          <TextButton disabled={busy} onClick={() => void cancel()}>Cancel</TextButton>
        ) : null}
        {status.agent === 'copilot' ? (
          <TextButton icon={<ExternalLink size={14} aria-hidden="true" />} onClick={() => openExternalUrl(copilotTokenPageUrl)}>
            Get a token
          </TextButton>
        ) : null}
        {status.agent === 'claude-code' && !pasteToken && step === 'idle' ? (
          <TextButton variant="subtle" disabled={busy} onClick={() => setPasteToken(true)}>Paste a token</TextButton>
        ) : null}
        {canSignOut && step === 'idle' ? (
          <TextButton variant="danger" icon={<LogOut data-directional size={14} aria-hidden="true" />} disabled={busy} onClick={() => signOut()}>
            {status.agent === 'copilot' ? 'Remove token' : 'Sign out'}
          </TextButton>
        ) : null}
      </div>
    </li>
  )
}
