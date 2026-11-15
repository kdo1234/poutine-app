import { RotateCcw } from 'lucide-react'
import { TextButton } from '../TextButton'
import type { SettingsPanelProps } from '../settingsPanelProps'

export type ViewStateSettingsProps = Pick<SettingsPanelProps, 'onResetViewState'>

/** Settings › Appearance › View State. The reset handler stays with the shell; this section only wires the button. */
export function ViewStateSettings({ onResetViewState }: ViewStateSettingsProps) {
  return (
    <section className="settings-section">
      <h2>View State</h2>
      <div className="settings-action-list">
        <TextButton type="button" icon={<RotateCcw size={14} />} onClick={onResetViewState}>
          Reset Tabs, Groups, and Menu
        </TextButton>
      </div>
      <small className="settings-muted">Saves any unsaved edits, then closes every other tab, clears tab groups and widths, restores the sidebar, and resets density and text size. It asks first.</small>
    </section>
  )
}
