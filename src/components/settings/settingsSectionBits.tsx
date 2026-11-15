import { FileCode2 } from 'lucide-react'
import { InlineNotice } from '../InlineNotice'
import type { VaultSettingsSectionStatus } from '../../app/vaultSettingsSaveStatus'
import { RefreshActionIcon } from '../ActionIcons'
import { StatusLine } from '../FormAtoms'
import { TextButton } from '../TextButton'

/** A Settings section's own "saved" line (CW9); its errors are under its field instead. */
export function SettingsSectionSaved({ status }: { status?: VaultSettingsSectionStatus }) {
  return status?.kind === 'saved' ? <InlineNotice live>{status.message}</InlineNotice> : null
}

/** A vault config file that could not be read (FR60): the plain reason, Open file and Reload; its fields stay disabled. */
export function ConfigFileProblem({ problem, title, onOpenFile, onReload }: { problem: { path: string; message: string }; title: string; onOpenFile?: (title: string, path: string) => void; onReload: () => void }) {
  return (
    <div className="load-state-notice" role="alert">
      <StatusLine error>{problem.message}</StatusLine>
      {onOpenFile ? <TextButton variant="subtle" icon={<FileCode2 size={14} aria-hidden="true" />} onClick={() => onOpenFile(title, problem.path)}>Open file</TextButton> : null}
      <TextButton variant="subtle" icon={<RefreshActionIcon size={14} aria-hidden="true" />} onClick={onReload}>Reload</TextButton>
    </div>
  )
}
