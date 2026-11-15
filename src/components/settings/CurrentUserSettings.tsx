import { settingsPanelMeta } from '../../app/panelMeta'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { SettingsSectionSaved } from './settingsSectionBits'

export type CurrentUserSettingsProps = Pick<SettingsPanelProps, 'currentUserField' | 'settingsSectionStatuses'>

/** Settings › Profile › Current User. The person chooser is the field the shell passes in. */
export function CurrentUserSettings({ currentUserField, settingsSectionStatuses }: CurrentUserSettingsProps) {
  return (
    <section className="settings-section settings-inline-section">
      <h2>{settingsPanelMeta.sections.currentUser.label}</h2>
      {currentUserField}
      <SettingsSectionSaved status={settingsSectionStatuses?.currentUser} />
    </section>
  )
}
