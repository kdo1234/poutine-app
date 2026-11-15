import { settingsPanelMeta } from '../../app/panelMeta'
import { requestVaultConfigReload, vaultConfigFileProblem } from '../../app/vaultConfigFileErrors'
import { Divider } from '../FormAtoms'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextareaInput } from '../TextareaInput'
import { ConfigFileProblem, SettingsSectionSaved } from './settingsSectionBits'

export type SystemPromptSettingsProps = Pick<SettingsPanelProps, 'workspaceReady' | 'vaultPath' | 'systemPromptDraft' | 'onSystemPromptChange' | 'systemPromptDictation' | 'settingsSavedMessage' | 'settingsSectionStatuses' | 'onOpenVaultFile' | 'vaultConfigFileErrors'>

/** Settings › Profile › System Prompt. Dictation and the autosave line stay with this section. */
export function SystemPromptSettings({
  vaultPath,
  systemPromptDraft,
  onSystemPromptChange,
  systemPromptDictation,
  settingsSavedMessage,
  settingsSectionStatuses = {},
  onOpenVaultFile,
  vaultConfigFileErrors,
}: SystemPromptSettingsProps) {
  // FR60: a config file that could not be read keeps its fields disabled, with Open file / Reload.
  // The field stays editable while the vault is still opening: that edit is kept (STORE-4).
  const settingsFileProblem = vaultConfigFileProblem(vaultConfigFileErrors, 'settings')
  return (
    <section className="settings-section">
      <div>
        <h2>{settingsPanelMeta.sections.systemPrompt.label}</h2>
        <p>{settingsPanelMeta.sections.systemPrompt.description}</p>
      </div>
      {settingsFileProblem ? (
        <ConfigFileProblem problem={settingsFileProblem} title="settings.yaml" onOpenFile={onOpenVaultFile} onReload={() => requestVaultConfigReload(vaultPath)} />
      ) : null}
      <div className="settings-field">
        <span className="sr-only">{settingsPanelMeta.sections.systemPrompt.label}</span>
        <TextareaInput
          label={settingsPanelMeta.sections.systemPrompt.label}
          disabled={Boolean(settingsFileProblem)}
          value={systemPromptDraft}
          rows={1}
          dictationButton={systemPromptDictation}
          error={settingsSectionStatuses.systemPrompt?.kind === 'error' ? settingsSectionStatuses.systemPrompt.message : undefined}
          onChange={onSystemPromptChange}
        />
      </div>
      <SettingsSectionSaved status={settingsSectionStatuses.systemPrompt} />
      {settingsSavedMessage ? <small>{settingsSavedMessage}</small> : null}
      <Divider />
    </section>
  )
}
