import { ChevronsUpDown } from 'lucide-react'
import { settingsPanelMeta } from '../../app/panelMeta'
import { modelSelectKey } from '../../services/ai'
import { ModelPicker } from '../ModelPicker'
import type { SettingsPanelProps } from '../settingsPanelProps'

export type ModelSettingsProps = Pick<SettingsPanelProps, 'selectedModel' | 'availableModels' | 'modelReadinessReason' | 'modelOptionLabel' | 'onSelectModel'>

/** Settings › AI › Model. */
export function ModelSettings({ selectedModel, availableModels, modelReadinessReason, modelOptionLabel, onSelectModel }: ModelSettingsProps) {
  const selectedModelKey = modelSelectKey(selectedModel)
  return (
    <section className="settings-section">
      <div className="model-settings-stack">
        <div className="model-chooser-row">
          <h2>{settingsPanelMeta.sections.model.label}</h2>
          <div className="model-chooser settings-model-chooser settings-chooser-surface">
            <span className="sr-only">{settingsPanelMeta.sections.model.label}</span>
            <ModelPicker
              controlClassName="field-bare"
              inputClassName="settings-select"
              label={settingsPanelMeta.sections.model.label}
              value={availableModels.find((item) => modelSelectKey(item) === selectedModelKey) ?? null}
              options={availableModels}
              optionLabel={modelOptionLabel}
              tooltip={modelOptionLabel(selectedModel)}
              readinessReason={modelReadinessReason}
              onChange={(model) => { if (model) onSelectModel(model) }}
            />
            <ChevronsUpDown className="settings-chooser-chevron" size={16} aria-hidden="true" />
          </div>
        </div>
      </div>
    </section>
  )
}
