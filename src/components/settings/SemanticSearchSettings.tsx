import { ChevronsUpDown } from 'lucide-react'
import { embeddingStatusLabel } from '../../app/backgroundEmbeddingPolicy'
import { settingsPanelMeta } from '../../app/panelMeta'
import { RefreshActionIcon } from '../ActionIcons'
import { SelectInput, SettingsToggleRow, StatusLine } from '../FormAtoms'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextButton } from '../TextButton'
import { useOllamaEmbeddingModels } from '../useOllamaInventory'

export type SemanticSearchSettingsProps = Pick<SettingsPanelProps, 'workspaceReady' | 'ollamaInventory' | 'embeddingModel' | 'onEmbeddingModelChange' | 'embeddingStatus' | 'onRebuildEmbeddings' | 'backgroundEmbeddingConsent' | 'onBackgroundEmbeddingConsentChange'> & {
  /** Derived once in the panel; Model manager uses the same host. */
  embeddingHost: { host: string; loopback: boolean }
}

/** Settings › AI › Semantic Search. The installed embedding models are loaded here. */
export function SemanticSearchSettings({
  workspaceReady,
  ollamaInventory,
  embeddingModel,
  onEmbeddingModelChange,
  embeddingStatus,
  onRebuildEmbeddings,
  backgroundEmbeddingConsent,
  onBackgroundEmbeddingConsentChange,
  embeddingHost,
}: SemanticSearchSettingsProps) {
  const embeddingModelNames = useOllamaEmbeddingModels(ollamaInventory)
  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2>{settingsPanelMeta.sections.semanticSearch.label}</h2>
      </div>
      <small className="settings-muted">{settingsPanelMeta.sections.semanticSearch.description}</small>
      <div className="model-chooser settings-model-chooser settings-chooser-surface">
        <span className="sr-only">{settingsPanelMeta.sections.semanticSearch.modelLabel}</span>
        <SelectInput
          controlClassName="field-bare"
          inputClassName="settings-select"
          label={settingsPanelMeta.sections.semanticSearch.modelLabel}
          data-tooltip={embeddingModel || settingsPanelMeta.sections.semanticSearch.disabledOptionLabel}
          value={embeddingModel}
          onChange={onEmbeddingModelChange}
        >
          <option value="">{settingsPanelMeta.sections.semanticSearch.disabledOptionLabel}</option>
          {embeddingModel && !embeddingModelNames.includes(embeddingModel) ? (
            <option value={embeddingModel}>{embeddingModel}</option>
          ) : null}
          {embeddingModelNames.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </SelectInput>
        <ChevronsUpDown className="settings-chooser-chevron" size={16} aria-hidden="true" />
      </div>
      <div className="settings-action-list">
        <TextButton
          disabled={!workspaceReady || !embeddingModel || !onRebuildEmbeddings || embeddingStatus?.state === 'running'}
          icon={<RefreshActionIcon size={14} />}
          onClick={() => onRebuildEmbeddings?.()}
        >
          {settingsPanelMeta.sections.semanticSearch.rebuildLabel}
        </TextButton>
      </div>
      {embeddingModel && embeddingHost.loopback ? (
        <small className="settings-muted">{settingsPanelMeta.sections.semanticSearch.localDetail}</small>
      ) : null}
      {onBackgroundEmbeddingConsentChange && !embeddingHost.loopback ? (
        <SettingsToggleRow
          title={settingsPanelMeta.sections.semanticSearch.remoteConsentLabel(embeddingHost.host)}
          description={settingsPanelMeta.sections.semanticSearch.remoteConsentDetail}
          checked={Boolean(backgroundEmbeddingConsent)}
          disabled={!embeddingModel}
          onChange={onBackgroundEmbeddingConsentChange}
        />
      ) : null}
      {embeddingStatus ? (
        <StatusLine error={embeddingStatus.state === 'error'}>
          {embeddingStatusLabel(embeddingModel, embeddingStatus)}
        </StatusLine>
      ) : null}
    </section>
  )
}
