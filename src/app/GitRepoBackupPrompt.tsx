import { Archive, Clock3 } from 'lucide-react'
import { CenteredPopup } from '../components/CenteredPopup'
import { TextButton } from '../components/TextButton'
import type { GitRepoBackupStatusResult } from '../platform/gitPlatformTypes'
import { gitBackupReminderBody } from './gitBackupReminderPolicy'

export type GitRepoBackupPromptState = Extract<GitRepoBackupStatusResult, { ok: true }>

export function GitRepoBackupPrompt({
  open,
  status,
  phase,
  error,
  onCreateBackup,
  onDismiss,
}: {
  open: boolean
  /** The prompt's status, kept through the exit animation (useMotionPresenceValue). */
  status: GitRepoBackupPromptState | null
  phase: 'idle' | 'creating'
  error: string | null
  onCreateBackup: () => void
  onDismiss: () => void
}) {
  const commitLabel = status?.latestCommit ? status.latestCommit.slice(0, 7) : null
  return (
    <CenteredPopup
      open={open}
      title="Back up your vault?"
      ariaLabel="Back up your vault"
      size="sm"
      className="git-repo-backup-dialog"
      onClose={onDismiss}
      actionsClassName="popup-actions-split git-repo-backup-actions"
      actions={(
        <>
          <TextButton icon={<Clock3 />} onClick={onDismiss} disabled={phase === 'creating'}>
            Later
          </TextButton>
          <TextButton icon={<Archive />} onClick={onCreateBackup} disabled={phase === 'creating'}>
            {phase === 'creating' ? 'Creating…' : 'Create Backup'}
          </TextButton>
        </>
      )}
    >
      <div className="git-repo-backup-body">
        {gitBackupReminderBody()}
      </div>
      {commitLabel || status?.latestCommitAt ? (
        <div className="git-repo-backup-meta">
          {commitLabel ? `Latest commit ${commitLabel}` : 'Latest commit'}
          {status?.latestCommitAt ? ` · ${new Date(status.latestCommitAt).toLocaleString()}` : ''}
        </div>
      ) : null}
      {error ? <div className="git-repo-backup-error">{error}</div> : null}
    </CenteredPopup>
  )
}
