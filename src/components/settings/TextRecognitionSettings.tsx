import { useState } from 'react'
import { isEnterKey } from '../../app/keyboardMatch'
import { settingsPanelMeta } from '../../app/panelMeta'
import { agreementThresholdLabel, ocrModelState, ocrModelStateText, snapAgreementThreshold } from '../../app/textRecognitionModel'
import { useSetting } from '../../app/useSetting'
import { errorMessage, isAbortError } from '../../domain/errors'
import { pullOllamaModel } from '../../services/ollamaModelManager'
import { settingStore } from '../../services/settingStore'
import { RangeInput, SettingsToggleRow, StatusLine } from '../FormAtoms'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextButton } from '../TextButton'

export type TextRecognitionSettingsProps = Pick<SettingsPanelProps, 'ollamaBaseUrl' | 'ollamaInventory' | 'ollamaInventoryError' | 'onRefreshOllama'>

/**
 * Settings › AI › Text recognition (CAM-5, D7, D8): the Ollama vision model that reads page images a
 * second time, its state on this Mac's Ollama with an Install button (the model manager's pull, so
 * the download source and consent rules are the same), and how alike the two readings must be.
 */
export function TextRecognitionSettings({ ollamaBaseUrl, ollamaInventory, ollamaInventoryError, onRefreshOllama }: TextRecognitionSettingsProps) {
  const meta = settingsPanelMeta.sections.textRecognition
  const enabled = useSetting('ocrOllamaEnabled')
  const model = useSetting('ocrOllamaModel')
  const threshold = useSetting('ocrAgreementThreshold')
  const [draft, setDraft] = useState<string | null>(null)
  const [installing, setInstalling] = useState<number | null | false>(false)
  const [failure, setFailure] = useState('')
  const state = ocrModelState({ model, baseUrl: ollamaBaseUrl, inventory: ollamaInventory, inventoryError: ollamaInventoryError })

  function commitModel() {
    if (draft !== null && draft.trim() !== model) settingStore('ocrOllamaModel').set(draft.trim())
    setDraft(null)
  }

  async function install() {
    setFailure('')
    setInstalling(null)
    try {
      await pullOllamaModel(model, ollamaBaseUrl, { onProgress: (progress) => setInstalling(progress.fraction ?? null) })
    } catch (error) {
      if (!isAbortError(error)) setFailure(errorMessage(error))
    } finally {
      setInstalling(false)
      onRefreshOllama()
    }
  }

  const progressText = installing === false ? '' : installing === null ? meta.installing : `${meta.installing} ${Math.round(installing * 100)}%`
  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2>{meta.label}</h2>
      </div>
      <small className="settings-muted">{meta.description}</small>
      <SettingsToggleRow title={meta.enabledLabel} description={meta.enabledDetail} checked={enabled} onChange={(next) => settingStore('ocrOllamaEnabled').set(next)} />
      <input
        aria-label={meta.modelLabel}
        className="settings-text-input"
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={draft ?? model}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commitModel}
        onKeyDown={(event) => { if (isEnterKey(event)) commitModel() }}
      />
      <StatusLine error={state === 'not-running' || Boolean(failure)}>{failure || progressText || ocrModelStateText(state, model)}</StatusLine>
      <div className="settings-action-list">
        <TextButton disabled={installing !== false || state === 'installed' || state === 'no-model' || state === 'not-running' || state === 'checking'} onClick={() => void install()}>
          {meta.installLabel}
        </TextButton>
      </div>
      <label className="settings-font-scale-range">
        <span>{meta.thresholdLabel}: {agreementThresholdLabel(threshold)}</span>
        <RangeInput label={meta.thresholdLabel} min={0.5} max={0.95} step={0.05} value={threshold} onChange={(next) => settingStore('ocrAgreementThreshold').set(snapAgreementThreshold(next))} />
      </label>
      <small className="settings-muted">{meta.thresholdDetail}</small>
    </section>
  )
}
