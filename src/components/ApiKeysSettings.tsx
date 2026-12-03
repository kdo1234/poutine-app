import { useEffect, useState } from 'react'
import { useDeviceClass } from '../app/deviceClassContext'
import { isWindowsDeviceClass } from '../domain/deviceClass'
import { Check, KeyRound, Trash2 } from 'lucide-react'
import { isImeCompositionKeyEvent } from '../app/keyboardMatch'
import { userFacingError } from '../domain/errorText/errorCore'
import { apiKeyProviders, apiKeysAvailable, apiKeyStatus, apiKeyTestAvailable, deleteApiKey, providerKeyNeedsEndpoint, reinstallProviderKeyLabel, setApiKey, testApiKey } from '../services/apiKeys'
import { loadReinstallKeysPrompt, settleReinstallKeysPrompt, useReinstallKeysPrompt } from '../app/reinstallKeysPrompt'
import { TextButton } from './TextButton'
import type { ProviderKind } from '../domain/types'
import { providerKeyTestMessage } from '../domain/providerApiKeys'
import { StatusLine } from './FormAtoms'
import { errorMessageOr } from '../domain/errors.ts'

type ProviderKeyState = {
  saved: boolean
  draft: string
  endpoint: string
  testing: boolean
  message: string
  error: boolean
  confirmingRemove: boolean
}

const emptyState: ProviderKeyState = { saved: false, draft: '', endpoint: '', testing: false, message: '', error: false, confirmingRemove: false }

/** Where a provider key is kept. The Mac names the Keychain; Windows names DPAPI. */
function apiKeyStorageSentence(windows: boolean) {
  return windows
    ? 'Keys are encrypted with Windows DPAPI and stored only on this device. They are never written to the vault or synced.'
    : 'Keys are encrypted with the system keychain and stored only on this device. They are never written to the vault or synced.'
}

/**
 * Settings section for provider API keys. Self-contained: reads and writes
 * keys through the secure-storage-backed apiKeys service, never through
 * vault or synced settings. The editor renders nothing when the platform has
 * no secure storage. `promptOnly` (the welcome panel) is the iOS reinstall Keep/Remove
 * list and never the editor; Settings shows both, with "Test key" on iOS.
 */
export function ApiKeysSettings({ promptOnly = false }: { promptOnly?: boolean } = {}) {
  const windows = isWindowsDeviceClass(useDeviceClass())
  const available = apiKeysAvailable()
  const [stateByProvider, setStateByProvider] = useState<Partial<Record<ProviderKind, ProviderKeyState>>>({})
  // Set when which keys are saved could not be read: that is an error, never "no key saved".
  const [statusError, setStatusError] = useState('')
  const reinstall = useReinstallKeysPrompt()
  const [reinstallError, setReinstallError] = useState('')
  const [confirmingReinstallRemove, setConfirmingReinstallRemove] = useState(false)
  const [reinstallMessage, setReinstallMessage] = useState<{ text: string; error: true } | null>(null)

  useEffect(() => {
    if (!available || promptOnly) return
    let cancelled = false
    // Presence only — the renderer never reads a key back.
    void (async () => {
      let status: Partial<Record<ProviderKind, boolean>>
      try {
        status = await apiKeyStatus()
      } catch (error: unknown) {
        if (!cancelled) setStatusError(userFacingError(error, { action: 'check which API keys are saved on this device' }))
        return
      }
      if (cancelled) return
      setStatusError('')
      setStateByProvider((current) => {
        const next = { ...current }
        for (const { provider } of apiKeyProviders) {
          next[provider] = { ...(next[provider] ?? emptyState), saved: Boolean(status[provider]) }
        }
        return next
      })
    })()
    return () => { cancelled = true }
  }, [available, promptOnly])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        await loadReinstallKeysPrompt()
      } catch (error: unknown) {
        if (!cancelled) setReinstallError(userFacingError(error, { action: 'check for API keys left from a previous install' }))
        return
      }
      if (!cancelled) setReinstallError('')
    })()
    return () => { cancelled = true }
  }, [])

  const showEditor = available && !promptOnly
  const rows = reinstall.prompt
    ? reinstall.accounts.flatMap((account) => {
      const label = reinstallProviderKeyLabel(account)
      return label ? [{ account, label }] : []
    })
    : []
  if (!showEditor && rows.length === 0 && !reinstallError) return null

  const patchState = (provider: ProviderKind, patch: Partial<ProviderKeyState>) => {
    setStateByProvider((current) => ({ ...current, [provider]: { ...(current[provider] ?? emptyState), ...patch } }))
  }

  const saveKey = async (provider: ProviderKind) => {
    const draft = stateByProvider[provider]?.draft ?? ''
    const endpoint = stateByProvider[provider]?.endpoint ?? ''
    if (!draft.trim()) return
    try {
      await setApiKey(provider, draft, endpoint)
      patchState(provider, { saved: true, draft: '', endpoint: '', message: 'Key saved.', error: false })
    } catch (error) {
      patchState(provider, { message: errorMessageOr(error, 'Unable to save key.'), error: true })
    }
  }

  const testKey = async (provider: ProviderKind) => {
    patchState(provider, { testing: true, message: '', error: false })
    const result = await testApiKey(provider)
    patchState(provider, { testing: false, message: providerKeyTestMessage(result), error: result.kind !== 'ok' })
  }

  const removeKey = async (provider: ProviderKind) => {
    try {
      await deleteApiKey(provider)
      patchState(provider, { saved: false, draft: '', message: 'Key removed.', error: false, confirmingRemove: false })
    } catch (error) {
      patchState(provider, { message: errorMessageOr(error, 'Unable to remove key.'), error: true, confirmingRemove: false })
    }
  }

  const settleReinstall = async (removing: string[]) => {
    setReinstallMessage(null)
    try {
      await settleReinstallKeysPrompt(removing)
      setConfirmingReinstallRemove(false)
    } catch (error) {
      setReinstallMessage({ text: userFacingError(error, { action: removing.length === 0 ? 'keep the API keys left from a previous install' : 'remove the API keys left from a previous install' }), error: true })
    }
  }

  const reinstallBody = rows.length === 1
    ? 'It is still on this device. Keep is the default. Remove deletes it from this device.'
    : 'They are still on this device. Keep is the default. Remove deletes them from this device.'

  return (
    <>
      {rows.length > 0 || reinstallError ? (
        <section className="settings-section" aria-labelledby="reinstall-provider-keys-heading">
          <div>
            <h2 id="reinstall-provider-keys-heading">{rows.length === 1 ? '1 API key from a previous install' : 'API keys from a previous install'}</h2>
            {rows.length > 0 ? <p>{reinstallBody}</p> : null}
          </div>
          {reinstallError ? <small className="settings-status-message is-error" role="alert">{reinstallError}</small> : null}
          {rows.length > 0 ? (
            <>
              <ul>
                {rows.map((row) => <li key={row.account}>{row.label}</li>)}
              </ul>
              <div className="settings-api-key-controls">
                {confirmingReinstallRemove ? (
                  <>
                    <TextButton variant="danger" icon={<Trash2 size={14} />} onClick={() => void settleReinstall(rows.map((row) => row.account))}>
                      Confirm remove
                    </TextButton>
                    <TextButton onClick={() => setConfirmingReinstallRemove(false)}>Cancel</TextButton>
                  </>
                ) : (
                  <>
                    <TextButton onClick={() => void settleReinstall([])}>Keep</TextButton>
                    <TextButton variant="danger" icon={<Trash2 size={14} />} onClick={() => setConfirmingReinstallRemove(true)}>
                      Remove
                    </TextButton>
                  </>
                )}
              </div>
              {reinstallMessage ? <StatusLine error={reinstallMessage.error}>{reinstallMessage.text}</StatusLine> : null}
            </>
          ) : null}
        </section>
      ) : null}
      {showEditor ? (
        <section className="settings-section">
          <div>
            <h2>API keys</h2>
            <p>{apiKeyStorageSentence(windows)}</p>
          </div>
          {statusError ? <small className="settings-status-message is-error" role="alert">{statusError}</small> : null}
          {apiKeyProviders.map(({ provider, label, hint }) => {
            const state = stateByProvider[provider] ?? emptyState
            return (
              <div key={provider} className="settings-inline-section settings-api-key-row">
                <h3>{label}</h3>
                <small className="settings-muted">{state.saved ? 'Key saved on this device.' : hint}</small>
                {providerKeyNeedsEndpoint(provider) ? (
                  <input
                    aria-label={`${label} endpoint`}
                    className="settings-text-input"
                    type="url"
                    autoComplete="off"
                    autoCapitalize="none"
                    placeholder="https://example.openai.azure.com"
                    value={state.endpoint}
                    onChange={(event) => patchState(provider, { endpoint: event.currentTarget.value, message: '' })}
                  />
                ) : null}
                <div className="settings-api-key-controls">
                  <input
                    aria-label={`${label} API key`}
                    className="settings-text-input"
                    type="password"
                    autoComplete="off"
                    placeholder={state.saved ? 'Replace saved key' : 'Paste API key'}
                    value={state.draft}
                    onChange={(event) => patchState(provider, { draft: event.currentTarget.value, message: '' })}
                    onKeyDown={(event) => { if (isImeCompositionKeyEvent(event)) return; if (event.key === 'Enter') { event.preventDefault(); void saveKey(provider) } }}
                  />
                  <TextButton
                    icon={state.saved ? <Check size={14} /> : <KeyRound size={14} />}
                    disabled={!state.draft.trim()}
                    onClick={() => void saveKey(provider)}
                  >
                    Save
                  </TextButton>
                  {state.saved && apiKeyTestAvailable() ? (
                    <TextButton disabled={state.testing} onClick={() => void testKey(provider)}>
                      {state.testing ? 'Testing…' : 'Test key'}
                    </TextButton>
                  ) : null}
                  {state.saved ? (
                    state.confirmingRemove ? (
                      <>
                        <TextButton variant="danger" icon={<Trash2 size={14} />} onClick={() => void removeKey(provider)}>
                          Confirm remove
                        </TextButton>
                        <TextButton onClick={() => patchState(provider, { confirmingRemove: false })}>Cancel</TextButton>
                      </>
                    ) : (
                      <TextButton variant="danger" icon={<Trash2 size={14} />} onClick={() => patchState(provider, { confirmingRemove: true })}>
                        Remove
                      </TextButton>
                    )
                  ) : null}
                </div>
                {state.message ? (
                  <StatusLine error={state.error}>{state.message}</StatusLine>
                ) : null}
              </div>
            )
          })}
        </section>
      ) : null}
    </>
  )
}
