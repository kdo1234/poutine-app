import { AlertTriangle } from 'lucide-react'
import { RefreshActionIcon } from './ActionIcons'
import { TextButton } from './TextButton'
import { syncStatusSummary, useVaultSyncStatus } from '../app/syncStatusStore'
import { cx } from '../app/uiText'

/**
 * Persistent app-chrome sync status for the open vault: "Synced N min ago"
 * or "Sync error", with one tooltip line per sync path (LAN / Remote: last
 * success, peer, open error). Reads the device-local persisted record
 * (syncStatusStore), so it survives panel remounts and app restarts.
 * Clicking opens the Sync panel. Hidden until the vault has synced once.
 */
export function SyncStatusIndicator({ vaultPath, onOpen }: { vaultPath: string; onOpen: () => void }) {
  const status = useVaultSyncStatus(vaultPath)
  const summary = syncStatusSummary(status)
  if (summary.tone === 'none') return null
  return (
    <TextButton
      variant="subtle"
      className={cx('sync-status-indicator', summary.tone === 'error' && 'is-error')}
      icon={summary.tone === 'error' ? <AlertTriangle size={12} /> : <RefreshActionIcon size={12} />}
      data-tooltip={summary.lines.join('\n')}
      data-testid="sync-status-indicator"
      onClick={onOpen}
    >
      {summary.label}
    </TextButton>
  )
}
