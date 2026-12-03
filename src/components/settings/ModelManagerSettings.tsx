import { useState } from 'react'
import { Check } from 'lucide-react'
import { isEnterKey } from '../../app/keyboardMatch'
import type { PlatformUiPolicy } from '../../app/platformPolicy'
import { settingsPanelMeta } from '../../app/panelMeta'
import { defaultOllamaBaseUrl } from '../../config/appConfig'
import { ollamaBaseUrlProblem } from '../../domain/baseUrl'
import { addressUnreachableMessage } from '../../domain/errorText/http'
import { errorMessageOr } from '../../domain/errors'
import { listOllamaModels, normalizedOllamaBaseUrl } from '../../services/ai'
import { StatusLine } from '../FormAtoms'
import { RefreshActionIcon } from '../ActionIcons'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextButton } from '../TextButton'

export type ModelManagerSettingsProps = Pick<SettingsPanelProps, 'selectedModel' | 'ollamaBaseUrl' | 'onOllamaBaseUrlChange' | 'ollamaInventoryStatus' | 'ollamaInventory' | 'ollamaInventoryError' | 'onRefreshOllama' | 'onRunCommand' | 'openParallelRequests' | 'activeBackgroundJobCount'> & {
  platform: Pick<PlatformUiPolicy, 'isMac' | 'canRestartOllama' | 'capabilities'>
  /** Derived once in the panel; Semantic Search uses the same host. */
  embeddingHost: { host: string; loopback: boolean }
}

/** Settings › AI › Model manager. The base URL draft and its validation stay here. */
export function ModelManagerSettings({
  selectedModel,
  ollamaBaseUrl,
  onOllamaBaseUrlChange,
  ollamaInventoryStatus,
  ollamaInventory,
  ollamaInventoryError,
  onRefreshOllama,
  onRunCommand,
  openParallelRequests,
  activeBackgroundJobCount,
  platform,
  embeddingHost,
}: ModelManagerSettingsProps) {
  const normalizedOllamaBaseUrlValue = normalizedOllamaBaseUrl(ollamaBaseUrl)
  const [ollamaBaseUrlDraftState, setOllamaBaseUrlDraftState] = useState(() => ({
    base: normalizedOllamaBaseUrlValue,
    value: normalizedOllamaBaseUrlValue,
  }))
  const [ollamaBaseUrlValidationState, setOllamaBaseUrlValidationState] = useState<{
    url: string
    phase: 'idle' | 'checking' | 'valid' | 'error'
    message: string
  }>({ url: normalizedOllamaBaseUrlValue, phase: 'idle', message: '' })
  const ollamaBaseUrlDraft = ollamaBaseUrlDraftState.base === normalizedOllamaBaseUrlValue
    ? ollamaBaseUrlDraftState.value
    : normalizedOllamaBaseUrlValue
  const ollamaBaseUrlValidation = ollamaBaseUrlValidationState.url === ollamaBaseUrlDraft
    ? ollamaBaseUrlValidationState
    : { phase: 'idle' as const, message: '' }
  // FR61: a draft that is not http(s) with a host is shown as an error and never committed.
  const commitOllamaBaseUrl = (value: string) => {
    const problem = ollamaBaseUrlProblem(value)
    if (problem) {
      setOllamaBaseUrlDraftState({ base: normalizedOllamaBaseUrlValue, value })
      setOllamaBaseUrlValidationState({ url: value, phase: 'error', message: problem })
      return null
    }
    const normalized = normalizedOllamaBaseUrl(value)
    setOllamaBaseUrlDraftState({ base: normalizedOllamaBaseUrlValue, value: normalized })
    onOllamaBaseUrlChange(normalized)
    return normalized
  }
  const validateOllamaBaseUrl = async () => {
    const normalized = commitOllamaBaseUrl(ollamaBaseUrlDraft)
    if (!normalized) return
    setOllamaBaseUrlValidationState({ url: normalized, phase: 'checking', message: `Checking ${normalized}…` })
    try {
      const inventory = await listOllamaModels(normalized)
      setOllamaBaseUrlValidationState({ url: normalized, phase: 'valid', message: `Connected. ${inventory.installed.length} installed model${inventory.installed.length === 1 ? '' : 's'} found.` })
    } catch (error) {
      setOllamaBaseUrlValidationState({ url: normalized, phase: 'error', message: errorMessageOr(error, addressUnreachableMessage(normalized)) })
    }
  }
  return (
    <section className="settings-section">
      <div className="settings-section-header settings-model-manager-header">
        <h2>{settingsPanelMeta.sections.modelManager.label}</h2>
        <div className="settings-action-list settings-section-header-actions">
          <TextButton
            disabled={ollamaInventoryStatus === 'checking'}
            icon={<RefreshActionIcon size={14} />}
            onClick={onRefreshOllama}
          >
            {settingsPanelMeta.sections.model.refreshLabel}
          </TextButton>
          {platform.canRestartOllama ? (
            <TextButton icon={<RefreshActionIcon size={14} />} onClick={() => onRunCommand('sync.restartOllama')}>
              Restart Ollama
            </TextButton>
          ) : null}
        </div>
      </div>
      <div className="settings-card-grid">
        <div className="settings-status-card">
          <small>{settingsPanelMeta.sections.modelManager.cards.active.label}</small>
          <strong>{selectedModel.provider} · {selectedModel.model}</strong>
          <span>{selectedModel.provider === 'ollama' ? normalizedOllamaBaseUrl(selectedModel.baseUrl) : settingsPanelMeta.sections.model.remoteApiLabel}</span>
        </div>
        <div className="settings-status-card">
          <small>{settingsPanelMeta.sections.modelManager.cards.ollama.label}</small>
          <strong>{ollamaInventoryStatus}</strong>
          <span>{ollamaInventoryError || `${ollamaInventory?.installed.length ?? 0} installed · ${ollamaInventory?.loaded.length ?? 0} loaded`}</span>
        </div>
        <div className="settings-status-card">
          <small>{settingsPanelMeta.sections.modelManager.cards.queue.label}</small>
          <strong>{openParallelRequests} open</strong>
          <span>{activeBackgroundJobCount} {settingsPanelMeta.sections.modelManager.cards.queue.jobsSuffix}</span>
        </div>
      </div>
      <div className="settings-ollama-base-url-row">
        <label className="settings-ollama-base-url-label" htmlFor="settings-ollama-base-url">Ollama Base URL</label>
        <input
          id="settings-ollama-base-url"
          className="settings-text-input settings-ollama-base-url-input"
          type="url"
          value={ollamaBaseUrlDraft}
          placeholder={defaultOllamaBaseUrl}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => {
            setOllamaBaseUrlDraftState({ base: normalizedOllamaBaseUrlValue, value: event.target.value })
            setOllamaBaseUrlValidationState({ url: event.target.value, phase: 'idle', message: '' })
          }}
          onBlur={(event) => commitOllamaBaseUrl(event.target.value)}
          onKeyDown={(event) => {
            if (isEnterKey(event)) {
              event.preventDefault()
              void validateOllamaBaseUrl()
              event.currentTarget.blur()
            }
          }}
        />
        <TextButton
          type="button"
          disabled={ollamaBaseUrlValidation.phase === 'checking'}
          icon={<Check size={14} />}
          onClick={() => void validateOllamaBaseUrl()}
        >
          Validate
        </TextButton>
        {ollamaBaseUrlValidation.message ? (
          <StatusLine error={ollamaBaseUrlValidation.phase === 'error'}>
            {ollamaBaseUrlValidation.message}
          </StatusLine>
        ) : null}
      </div>
      {!embeddingHost.loopback ? (
        <small className="settings-muted">{settingsPanelMeta.sections.modelManager.lanBaseUrlNote(embeddingHost.host)}</small>
      ) : null}
      {platform.capabilities.lanSync ? <small className="settings-muted">{settingsPanelMeta.sections.modelManager.lanSharing}</small> : null}
    </section>
  )
}
