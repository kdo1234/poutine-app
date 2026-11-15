import { ChevronsUpDown, Database } from 'lucide-react'
import { settingsPanelMeta } from '../../app/panelMeta'
import type { PlatformUiPolicy } from '../../app/platformPolicy'
import { displayVaultPath } from '../../domain/pathDisplay'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextButton } from '../TextButton'

export type VaultChooserSettingsProps = Pick<SettingsPanelProps, 'vaultPath' | 'onChooseVault'> & {
  /** Mac shows the full vault path as a tooltip. The panel's platform, not a second read. */
  platform: Pick<PlatformUiPolicy, 'isMac'>
}

/** Settings › Vault › Vault. Chooses or creates the vault. */
export function VaultChooserSettings({ vaultPath, onChooseVault, platform }: VaultChooserSettingsProps) {
  const showVaultTooltip = platform.isMac
  return (
    <section className="settings-section settings-inline-section">
      <h2>{settingsPanelMeta.sections.vault.label}</h2>
      <TextButton
        className="button-no-sticky-focus vault-button settings-vault-button settings-chooser-surface"
        icon={<Database />}
        trailingIcon={<ChevronsUpDown className="settings-chooser-chevron" />}
        data-tooltip={showVaultTooltip ? vaultPath : undefined}
        data-tooltip-variant={showVaultTooltip ? 'path' : undefined}
        aria-label={`Open or create vault. Current vault: ${vaultPath}`}
        onClick={onChooseVault}
      >
        {displayVaultPath(vaultPath)}
      </TextButton>
    </section>
  )
}
