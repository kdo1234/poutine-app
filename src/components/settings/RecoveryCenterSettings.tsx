import { PackageOpen } from 'lucide-react'
import { appNoticeButtons, useAppNotices } from '../../app/appNoticeStore'
import { settingsPanelMeta } from '../../app/panelMeta'
import { recoveryCenterActions } from '../../app/releaseChecklists'
import { isVaultFileErrorNotice, isVaultReadErrorNotice } from '../../domain/appNotices'
import type { PoutineAppCommandId } from '../../platform/appCommandTypes'
import { StatusLine } from '../FormAtoms'
import { RefreshActionIcon } from '../ActionIcons'
import type { SettingsPanelProps } from '../settingsPanelProps'
import { TextButton } from '../TextButton'

function recoveryActionIcon(commandId: PoutineAppCommandId) {
  switch (commandId) {
    case 'sync.reindex':
      return <RefreshActionIcon size={14} />
    case 'file.exportDiagnostics':
      return <PackageOpen size={14} />
    default:
      return undefined
  }
}

export type RecoveryCenterSettingsProps = Pick<SettingsPanelProps, 'recoveryMessage' | 'onRunCommand'> & {
  /** The panel's notice list. File errors are filtered here; the panel still owns the recovery banner. */
  appNotices: ReturnType<typeof useAppNotices>
}

/** Settings › Recovery › File errors. Copy Diagnostics is the one export, on Mac and iOS. */
export function RecoveryCenterSettings({
  recoveryMessage,
  onRunCommand,
  appNotices,
}: RecoveryCenterSettingsProps) {
  // FR55 lists each unreadable file here. Vault file errors use the same notice list (no second slice).
  const recoveryFileNotices = appNotices.filter((notice) => isVaultReadErrorNotice(notice) || isVaultFileErrorNotice(notice))
  return (
    <section className="settings-section">
      {recoveryMessage ? <StatusLine>{recoveryMessage}</StatusLine> : null}
      <h2>{settingsPanelMeta.sections.recoveryCenter.errorsLabel}</h2>
      {recoveryFileNotices.length > 0 ? (
        <ol className="settings-recovery-errors">
          {recoveryFileNotices.map((notice) => (
            <li key={notice.key}>
              {/* Each file's own fix as its tray notice offers. */}
              <small>{notice.message}</small>{notice.action && <TextButton type="button" onClick={appNoticeButtons(notice).action?.onClick}>{notice.action.label}</TextButton>}
            </li>
          ))}
        </ol>
      ) : <small className="settings-muted">{settingsPanelMeta.sections.recoveryCenter.emptyLabel}</small>}
      <h2>{settingsPanelMeta.sections.recoveryCenter.actionsLabel}</h2>
      <div className="settings-action-list">
        {recoveryCenterActions
          .filter((action) => action.commandId !== 'sync.restartOllama')
          .map((action) => (
          <TextButton
            type="button"
            key={action.label}
            icon={recoveryActionIcon(action.commandId)}
            onClick={() => onRunCommand(action.commandId)}
          >
            {action.label}
          </TextButton>
        ))}
      </div>
    </section>
  )
}
