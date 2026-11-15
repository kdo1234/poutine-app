import { useSyncExternalStore } from 'react'
import { Check, Download, Trash2 } from 'lucide-react'
import { useMobileAppleSpeechRow, useMobileOnDeviceModelRows } from '../../app/useOnDeviceModels'
import { mlxCatalogLoadingMessage, mlxCatalogStatus, mlxUnavailableOnDeviceMessage, subscribeMlxCatalogStatus } from '../../domain/modelAvailability'
import { mlxDownloadActionLabel, mlxModelStateView } from '../../domain/mlxModelState'
import { modelDeleteConfirmation, onDeviceModelFootprintLine, onDeviceModelMetaLine } from '../../domain/onDeviceModels'
import { confirmDestructiveAction } from '../../platform/confirmDestructive'
import { ComponentSourcesSettings } from '../ComponentSourcesSettings'
import { Pill, StatusLine } from '../FormAtoms'
import { ModelLicenceNote } from '../ModelLicenceNote'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextButton } from '../TextButton'

function mlxModelDownloadStatusLabel(state: ReturnType<typeof mlxModelStateView>, statusDetail?: string): string | null {
  // Downloaded / not-downloaded state is already conveyed by the action buttons (Use / Download).
  // A failure string still shows after the row returns to notInstalled.
  if (state.state === 'downloading') return 'Downloading'
  const detail = statusDetail?.trim()
  if (detail) return detail
  if (state.state === 'error') return 'Download failed'
  return null
}

export type MobileComponentsSettingsProps = Pick<SettingsPanelProps, 'mlxModels' | 'selectedModel' | 'onDownloadMlx' | 'onCancelMlx' | 'onDeleteMlx' | 'onSelectModel'>

/** Settings › Integrations › Components, on a mobile build. Rendered only when mobile, so the row hook takes the real model list. */
function AppleSpeechModelRow() {
  const speech = useMobileAppleSpeechRow()
  if (!speech) return null
  return (
    <div className="mlx-model-list">
      <div className="mlx-model-row">
        <div className="mlx-model-info">
          <strong className="mlx-model-name">{speech.row.entry.label}</strong>
          <small className="mlx-model-state-text">{speech.row.statusLabel}</small>
        </div>
        <div className="mlx-model-actions">
          {speech.row.actions.systemDownload ? (
            <TextButton className="mlx-model-action-button" disabled={speech.busy} onClick={() => void speech.allowDownload()}>
              Allow download
            </TextButton>
          ) : null}
        </div>
      </div>
      {speech.message ? <StatusLine error>{speech.message}</StatusLine> : null}
    </div>
  )
}

export function MobileComponentsSettings({ mlxModels, selectedModel, onDownloadMlx, onCancelMlx, onDeleteMlx, onSelectModel }: MobileComponentsSettingsProps) {
  const mobileModelRows = useMobileOnDeviceModelRows(mlxModels, selectedModel)
  const catalogStatus = useSyncExternalStore(subscribeMlxCatalogStatus, mlxCatalogStatus)
  const deleteMlxModel = async (model: { id: string; displayName: string }) => {
    const row = mobileModelRows.get(model.id)
    const inUse = selectedModel.provider === 'mlx' && selectedModel.model === model.id
    const confirmed = await confirmDestructiveAction(modelDeleteConfirmation({
      label: model.displayName,
      inUse,
      ...(row?.entry.sizeBytes !== undefined ? { sizeBytes: row.entry.sizeBytes } : {}),
    }))
    if (confirmed) onDeleteMlx(model.id)
  }
  return (
    <section className="settings-section components-pane" aria-labelledby="settings-components-heading">
      <div className="settings-section-header">
        <h2 id="settings-components-heading">Components</h2>
      </div>
      <small className="settings-muted">On-device models download from Hugging Face, or from the mirror set under Download sources. Apple's speech model stays off this device until you tap Allow download.</small>
      <AppleSpeechModelRow />
      {mlxModels.length === 0 ? (
        catalogStatus === 'loading' ? (
          <small className="settings-muted">{mlxCatalogLoadingMessage}</small>
        ) : catalogStatus === 'unavailable' ? (
          <small className="settings-muted">{mlxUnavailableOnDeviceMessage}</small>
        ) : null
      ) : (
        <div className="mlx-model-list">
          {mlxModels.map((model) => {
            const state = mlxModelStateView(model.state)
            const downloadLabel = mlxDownloadActionLabel(model.state)
            const selected = selectedModel.provider === 'mlx' && selectedModel.model === model.id
            return (
              <div key={model.id} className="mlx-model-row">
                <div className="mlx-model-info">
                  <strong className="mlx-model-name">{model.displayName}</strong>
                  {mobileModelRows.get(model.id)?.recommended ? (
                    <span className="on-device-model-pills"><Pill className="on-device-model-pill is-recommended">Recommended</Pill></span>
                  ) : null}
                  {mobileModelRows.get(model.id) ? (
                    <small className="mlx-model-id on-device-model-meta">{onDeviceModelMetaLine(mobileModelRows.get(model.id)!)}</small>
                  ) : null}
                  <ModelLicenceNote entry={mobileModelRows.get(model.id)?.entry} />
                  {mlxModelDownloadStatusLabel(state, model.statusDetail) ? (
                    <small className="mlx-model-state-text" role={state.state === 'downloading' ? undefined : 'alert'}>{mlxModelDownloadStatusLabel(state, model.statusDetail)}</small>
                  ) : null}
                  {selected ? <small className="mlx-model-used-label">Used</small> : null}
                  <small className="mlx-model-id">{model.id}</small>
                  {onDeviceModelFootprintLine(model) ? <small className="mlx-model-id mlx-model-footprint">{onDeviceModelFootprintLine(model)}</small> : null}
                </div>
                <div className="mlx-model-actions">
                  {downloadLabel ? (
                    <TextButton className="mlx-model-action-button" icon={<Download size={16} />} onClick={() => onDownloadMlx(model.id)}>
                      {downloadLabel}
                    </TextButton>
                  ) : null}
                  {state.canCancel ? (
                    <TextButton className="mlx-model-action-button" onClick={() => onCancelMlx(model.id)}>
                      Cancel
                    </TextButton>
                  ) : null}
                  {state.canDelete ? (
                    <TextButton
                      className="mlx-model-action-button"
                      icon={<Trash2 size={16} />}
                      onClick={() => void deleteMlxModel(model)}
                    >
                      Delete
                    </TextButton>
                  ) : null}
                  {state.downloaded && !selected ? (
                    <TextButton
                      className="mlx-model-action-button"
                      onClick={() => onSelectModel({ provider: 'mlx', model: model.id })}
                      icon={<Check size={16} />}
                    >
                      Use
                    </TextButton>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
      <ComponentSourcesSettings />
    </section>
  )
}
