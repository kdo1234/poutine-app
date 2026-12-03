import { useState } from 'react'
import { Check, Download, Trash2, X } from 'lucide-react'
import { isIPadDeviceClass, isMacDeviceClass, isMobileBuild, isPhoneDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import type { DeviceClass } from '../domain/deviceClass'
import { generatedPlatformCapabilities } from '../domain/poutineRules'
import { useOllamaModelSource } from '../app/useOllamaModelSource'
import { useOnDeviceModels } from '../app/useOnDeviceModels'
import { mlxModelCatalog } from '../config/appConfig'
import { effectiveOllamaModelSource, ollamaModelSourceLabels, ollamaModelSourceLine, ollamaModelSources, ollamaModelSourceSummary, type OllamaModelSource } from '../domain/ollamaModelSource'
import { ModelLicenceNote } from './ModelLicenceNote'
import { formatModelBytes, modelDeleteConfirmation, onDeviceModelMetaLine, type OnDeviceModelKind, type OnDeviceModelRow } from '../domain/onDeviceModels'
import type { ModelConfig } from '../domain/types'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import type { OllamaModelInventory } from '../services/ai'
import { CenteredPopup } from './CenteredPopup'
import { useComponentFeatureStatus } from '../app/useComponentFeatureStatus'
import { ComponentFeatureLink } from './ComponentFeatureLink'
import { Pill, RadioGroup, SelectInput, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'

export type OnDeviceModelsSettingsProps = {
  ollamaBaseUrl: string
  ollamaInventory: OllamaModelInventory | null
  onRefreshOllama: () => void
  selectedModel: Pick<ModelConfig, 'provider' | 'model'> & { baseUrl?: string }
  onSelectModel: (model: ModelConfig) => void
  embeddingModel: string
}

const kindLabels: Record<OnDeviceModelKind, string> = {
  llm: 'Chat models',
  embedding: 'Embedding (semantic search)',
  speech: 'Speech to text',
}

const systemName = () => (isMobileBuild() ? 'iOS' : 'macOS')

/**
 * Settings → On-device models (desktop): chat, embedding and speech models
 * with size, RAM estimate, licence, languages, install state,
 * download/delete, "recommended for this device", and a consent prompt before
 * the OS downloads a system-managed asset, where each Ollama model downloads from
 * (Ollama or Hugging Face: one device-wide choice and a per-model override,
 * useOllamaModelSource), and the MLX chat models, whose Install… opens their rows
 * in Settings → Components (ComponentFeatureLink). The iOS Models section keeps its
 * own MLX rows (SettingsPanel) and reads the same view model for its details.
 */
function appleManagedDevice(deviceClass: DeviceClass) {
  return isMacDeviceClass(deviceClass) || isIPadDeviceClass(deviceClass) || isPhoneDeviceClass(deviceClass)
}

export function OnDeviceModelsSettings(props: OnDeviceModelsSettingsProps) {
  const deviceClass = useDeviceClass()
  const mlx = generatedPlatformCapabilities(deviceClass).mlx
  const source = useOllamaModelSource()
  const models = useOnDeviceModels({
    ollamaModelSource: source.choice,
    platform: 'mac',
    ollamaBaseUrl: props.ollamaBaseUrl,
    ollamaInventory: props.ollamaInventory,
    onRefreshOllama: props.onRefreshOllama,
    selectedModel: props.selectedModel,
    embeddingModel: props.embeddingModel,
  })
  const [consentRow, setConsentRow] = useState<OnDeviceModelRow | null>(null)
  // Every MLX model needs Apple silicon: an Intel Mac gets one line instead of the rows.
  const mlxSupport = useComponentFeatureStatus({ kind: 'mlx-chat', model: mlxModelCatalog[0]?.id ?? '' })
  const sourceOptions = ollamaModelSources.map((value) => ({ value, label: ollamaModelSourceLabels[value] }))
  const overrideCount = Object.keys(source.choice.overrides).length
  const download = async (row: OnDeviceModelRow) => {
    await source.saved()
    await models.downloadOllama(row)
  }

  const confirmDelete = async (row: OnDeviceModelRow) => {
    const confirmed = await confirmDestructiveAction(modelDeleteConfirmation({ label: row.entry.label, inUse: row.inUse, ...(row.entry.sizeBytes !== undefined ? { sizeBytes: row.entry.sizeBytes } : {}) }))
    if (confirmed) await models.deleteOllama(row)
  }

  const shownRows = models.rows.filter((row) => {
    if (!mlx && row.entry.runtime === 'mlx-swift') return false
    if (!appleManagedDevice(deviceClass) && (row.entry.runtime === 'system' || row.entry.managedBySystem)) return false
    return true
  })
  const groups = (['llm', 'embedding', 'speech'] as const)
    .map((kind) => ({ kind, rows: shownRows.filter((row) => row.entry.kind === kind) }))
    .filter((group) => group.rows.length > 0)

  return (
    <section className="settings-section on-device-models">
      <div className="settings-section-header">
        <h2>On-device models</h2>
      </div>
      <small className="settings-muted">
        {models.ollamaHost.loopback
          ? 'Models that run on this device. Recommended picks fit this device’s memory.'
          : `Chat and embedding models run on the Ollama at ${models.ollamaHost.host}; download or delete them on that machine.`}
      </small>
      {models.ollamaHost.loopback ? (
        <div className="on-device-model-source">
          <RadioGroup
            className="backend-options"
            optionClassName="backend-option"
            label="Download models from"
            name="ollama-model-source"
            value={source.choice.default}
            options={sourceOptions}
            onChange={source.setDefault}
          />
          <small className="settings-muted">{ollamaModelSourceSummary(source.choice.default, source.huggingFace)}</small>
          {overrideCount > 0 ? (
            <TextButton className="mlx-model-action-button" onClick={source.resetOverrides}>
              Reset all to default
            </TextButton>
          ) : null}
        </div>
      ) : null}
      {groups.map((group) => (
        <div key={group.kind} className="on-device-model-group">
          <h3 className="on-device-model-group-title">{kindLabels[group.kind]}</h3>
          <div className="mlx-model-list">
            {group.rows.map((row) => (
              <div key={row.entry.id} className="mlx-model-row on-device-model-row">
                <div className="mlx-model-info">
                  <strong className="mlx-model-name">{row.entry.label}</strong>
                  {row.recommended || row.inUse ? (
                    <span className="on-device-model-pills">
                      {row.recommended ? <Pill className="on-device-model-pill is-recommended">Recommended</Pill> : null}
                      {row.inUse ? <Pill className="on-device-model-pill">In use</Pill> : null}
                    </span>
                  ) : null}
                  <small className="mlx-model-id">{onDeviceModelMetaLine(row)}</small>
                  <ModelLicenceNote entry={row.entry} />
                  {row.fits === false ? (
                    <small className="mlx-model-state-text is-warning">More memory than this device can spare</small>
                  ) : null}
                  <small className={`mlx-model-state-text${row.upstreamChanged ? ' is-warning' : ''}`}>{row.statusLabel}</small>
                  {row.entry.runtime === 'ollama' && models.ollamaHost.loopback ? (
                    <small className="mlx-model-id">{ollamaModelSourceLine(row.entry, effectiveOllamaModelSource(source.choice, row.entry.id), source.huggingFace)}</small>
                  ) : null}
                </div>
                <div className="mlx-model-actions">
                  {row.entry.runtime === 'ollama' && models.ollamaHost.loopback ? (
                    <SelectInput
                      controlClassName="field-bare"
                      inputClassName="settings-select"
                      label={`Download ${row.entry.label} from`}
                      value={source.choice.overrides[row.entry.id] ?? 'default'}
                      onChange={(value) => source.setOverride(row.entry.id, value as OllamaModelSource | 'default')}
                    >
                      <option value="default">{`Use default (${ollamaModelSourceLabels[source.choice.default]})`}</option>
                      {sourceOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </SelectInput>
                  ) : null}
                  {row.actions.download ? (
                    <TextButton className="mlx-model-action-button" icon={<Download size={16} />} onClick={() => void download(row)}>
                      Download
                    </TextButton>
                  ) : null}
                  {row.actions.systemDownload ? (
                    <TextButton className="mlx-model-action-button" icon={<Download size={16} />} onClick={() => setConsentRow(row)}>
                      Download…
                    </TextButton>
                  ) : null}
                  {row.actions.cancel ? (
                    <TextButton className="mlx-model-action-button" icon={<X size={16} />} onClick={() => models.cancelOllama(row)}>
                      Cancel
                    </TextButton>
                  ) : null}
                  {row.actions.use && row.entry.runtime === 'ollama' ? (
                    <TextButton
                      className="mlx-model-action-button"
                      icon={<Check size={16} />}
                      onClick={() => props.onSelectModel({ provider: 'ollama', model: row.entry.id, baseUrl: props.ollamaBaseUrl })}
                    >
                      Use
                    </TextButton>
                  ) : null}
                  {row.upstreamChanged ? (
                    <>
                      <TextButton className="mlx-model-action-button" icon={<Download size={16} />} title="Ollama pulls the tag's current build, which can still differ from the verified one. Keep accepts the installed build." onClick={() => void download(row)}>
                        Re-pull
                      </TextButton>
                      <TextButton className="mlx-model-action-button" icon={<Check size={16} />} onClick={() => models.keepOllamaBuild(row)}>
                        Keep
                      </TextButton>
                    </>
                  ) : null}
                  {row.actions.delete ? (
                    <TextButton className="mlx-model-action-button" icon={<Trash2 size={16} />} onClick={() => void confirmDelete(row)}>
                      Delete
                    </TextButton>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {mlx ? <div className="on-device-model-group">
        <h3 className="on-device-model-group-title">MLX chat models (Apple silicon)</h3>
        {mlxSupport?.state === 'unsupported' ? (
          <small className="settings-muted">MLX chat models need a Mac with Apple silicon.</small>
        ) : (
          <>
            <small className="settings-muted">Poutine installs mlx-lm and each model's weights at a pinned revision, checksum-verified, and runs them offline. They are installed in Settings → Components.</small>
            <div className="mlx-model-list">
              {mlxModelCatalog.map((model) => (
                <div key={model.id} className="mlx-model-row on-device-model-row">
                  <div className="mlx-model-info">
                    <strong className="mlx-model-name">{model.displayName}</strong>
                    <small className="mlx-model-id">{model.id}</small>
                    <ComponentFeatureLink feature={{ kind: 'mlx-chat', model: model.id }} />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div> : null}
      {models.message ? <StatusLine error>{models.message}</StatusLine> : null}
      <CenteredPopup
        open={consentRow !== null}
        title={consentRow ? `Download ${consentRow.entry.label}?` : ''}
        onClose={() => setConsentRow(null)}
        actions={(
          <>
            <TextButton onClick={() => setConsentRow(null)}>Cancel</TextButton>
            <TextButton
              icon={<Download size={14} />}
              onClick={() => {
                const row = consentRow
                setConsentRow(null)
                if (row) void models.downloadSystemAsset(row)
              }}
            >
              Download
            </TextButton>
          </>
        )}
      >
        {consentRow ? (
          <p className="settings-muted">
            {consentRow.entry.label} is managed by {systemName()}. {systemName()} downloads it from Apple
            {consentRow.downloadBytes !== undefined ? ` (about ${formatModelBytes(consentRow.downloadBytes)})` : ''} and keeps it up to date;
            it then runs on this device.
          </p>
        ) : null}
      </CenteredPopup>
    </section>
  )
}
