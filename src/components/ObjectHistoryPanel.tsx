import { RotateCcw, X } from 'lucide-react'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { PhoneActionBar } from './ObjectDetailPanel'
import { SharedPanelHeader } from './SharedPanelHeader'
import { phoneCloseActionItem } from './phoneActionBarModel'
import { PanelIconButton } from './PanelIconButton'
import { CenteredPopup } from './CenteredPopup'
import { EmptyState, ProgressIndicator, SelectInput } from './FormAtoms'
import { buildUnifiedTextDiff } from '../domain/textDiff'
import { showChangesLabel } from '../domain/noteFeatureCopy'
import { TextButton } from './TextButton'

export const worktreeRevision = 'WORKTREE'

export type ObjectHistoryEntry = {
  revision: string
  shortRevision: string
  committedAt: string
  subject: string
  relativePath: string
  /** The commit deleted the file (labelled, never loaded or restored, FR83). */
  deleted?: boolean
}

export type ObjectHistoryPanelProps = {
  title: string
  filePath: string
  theme: 'dark' | 'light'
  entries: ObjectHistoryEntry[]
  leftRevision: string
  rightRevision: string
  leftContent: string
  rightContent: string
  loading: boolean
  loadingMore?: boolean
  hasMore?: boolean
  stale?: boolean
  error: string
  restoreDisabled: boolean
  restoreDisabledReason: string
  /** The file has changes History does not hold yet (FR92): the reason shows, with Restore after save. */
  restoreBlocked?: boolean
  onClose: () => void
  onSelectLeft: (revision: string) => void
  onSelectRight: (revision: string) => void
  onRestore: (revision: string) => void
  onRestoreAfterSave?: (revision: string) => void
  onLoadOlder?: () => void | Promise<void>
  /** Diff the selected non-deleted commit (or the newest) against the current text (CUT-4). */
  onShowChanges: () => void
  embedded?: boolean
}

function versionLabel(entry: ObjectHistoryEntry) {
  const date = new Date(entry.committedAt)
  const dateLabel = Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return `${entry.shortRevision}${entry.deleted ? ' · deleted' : ''}${dateLabel ? ` · ${dateLabel}` : ''}${entry.subject ? ` · ${entry.subject}` : ''}`
}

export function ObjectHistoryPanel({
  title,
  filePath,
  theme: _theme,
  entries,
  leftRevision,
  rightRevision,
  leftContent,
  rightContent,
  loading,
  loadingMore = false,
  hasMore = false,
  stale = false,
  error,
  restoreDisabled,
  restoreDisabledReason,
  restoreBlocked = false,
  onClose,
  onSelectLeft,
  onSelectRight,
  onRestore,
  onRestoreAfterSave,
  onLoadOlder,
  onShowChanges,
  embedded = false,
}: ObjectHistoryPanelProps) {
  const options = [{ revision: worktreeRevision, label: 'Current worktree' }, ...entries.map((entry) => ({ revision: entry.revision, label: versionLabel(entry) }))]
  const diffText = buildUnifiedTextDiff(leftContent, rightContent)
  void _theme
  const platform = usePlatformUiPolicy()
  const isPhone = platform.isPhone
  const phoneActions = isPhone ? <PhoneActionBar actions={[phoneCloseActionItem(onClose)]} /> : null
  const panel = (
    <section className="object-history-panel" aria-label={`History for ${title}`}>
      {platform.isNativePhoneChrome ? (
        <SharedPanelHeader actions={phoneActions} />
      ) : (
        <header className="object-history-header">
          <div className="object-history-heading">
            <div>
              <div className="object-history-title">{title}</div>
              <p>{filePath}</p>
            </div>
          </div>
          {isPhone ? phoneActions : null}
          {!isPhone && !embedded ? <PanelIconButton label="Close history" className="button-x" onClick={onClose}><X /></PanelIconButton> : null}
        </header>
      )}
      <div className="object-history-controls">
        <label>
          <span>From</span>
          <SelectInput label="From" controlClassName="field-control text-input-control object-history-select" value={leftRevision} onChange={onSelectLeft}>
            {options.map((option) => <option value={option.revision} key={`left-${option.revision}`}>{option.label}</option>)}
          </SelectInput>
        </label>
        <label>
          <span>To</span>
          <SelectInput label="To" controlClassName="field-control text-input-control object-history-select" value={rightRevision} onChange={onSelectRight}>
            {options.map((option) => <option value={option.revision} key={`right-${option.revision}`}>{option.label}</option>)}
          </SelectInput>
        </label>
        <TextButton className="object-history-show-changes" onClick={onShowChanges}>
          {showChangesLabel}
        </TextButton>
        <TextButton className="object-history-restore" icon={<RotateCcw />} disabled={restoreDisabled} data-tooltip={restoreDisabled ? restoreDisabledReason : 'Restore From'} onClick={() => onRestore(leftRevision)}>
          Restore From
        </TextButton>
      </div>
      {restoreBlocked && !error ? (
        <div className="object-history-blocked" role="status">
          <span>{restoreDisabledReason}</span>
          {onRestoreAfterSave ? <TextButton className="object-history-restore-after-save" disabled={loading} onClick={() => onRestoreAfterSave(leftRevision)}>Restore after save</TextButton> : null}
        </div>
      ) : null}
      {stale && !error ? <div className="object-history-stale">New history may be available</div> : null}
      {loading ? <ProgressIndicator label="Loading history…" className="object-history-progress" /> : null}
      {error ? <div className="object-history-error" role="alert">{error}</div> : null}
      {entries.length === 0 && !loading && !error ? <EmptyState className="object-history-empty">No committed history for this object yet.</EmptyState> : null}
      {hasMore ? (
        <TextButton className="object-history-load-more" disabled={loadingMore} onClick={() => void onLoadOlder?.()}>
          {loadingMore ? 'Loading older versions…' : 'Load older versions'}
        </TextButton>
      ) : null}
      <div className="screen-subscroll object-history-diff" aria-busy={loading}>
        <pre className="object-history-diff-text" data-testid="object-history-diff-text">{diffText}</pre>
      </div>
    </section>
  )
  if (embedded) return panel
  // Outside a workspace tab the history opens in the shared centered popup; the panel's own
  // header (or the iPhone action bar) carries the close action.
  return (
    <CenteredPopup open title={`History for ${title}`} hideTitle size="lg" className="object-history-popup" bodyClassName="object-history-popup-body" onClose={onClose}>
      {panel}
    </CenteredPopup>
  )
}
