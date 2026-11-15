import { GitCommitVertical } from 'lucide-react'
import type { ReactNode } from 'react'
import { agentRunHistoryLabel, agentRunRevertUndoLabel } from '../app/agentRunLogModel'
import { formatLocalDate } from '../domain/dateDisplay'
import { EmptyState, ProgressIndicator } from './FormAtoms'
import { AgentRunRevertAction } from './AgentRunRevertAction'
import type { GitHistoryState, OpenGitHistoryFile } from './gitHistoryPanelModel'
import { TextButton } from './TextButton'

function changedFileLabel(file: VaultGitHistoryEntry['changedFiles'][number]) {
  const status = file.status.trim()
  return status ? `${status} ${file.path}` : file.path
}

export function GitHistoryPanel({ state, actions, onOpenFileHistory, onLoadOlder, agentRunVaultPath, onAgentRunReverted }: {
  state: GitHistoryState
  actions?: ReactNode
  onOpenFileHistory?: OpenGitHistoryFile
  onLoadOlder?: () => void | Promise<void>
  /** Set on desktop when this vault can revert an agent run. The button is absent without it. */
  agentRunVaultPath?: string
  onAgentRunReverted?: () => void
}) {
  const loading = state.status === 'loading'
  const loadingMore = state.status === 'loading-more'
  return (
    <section className="panel-tool-content panel-tool-content-history" aria-busy={loading || loadingMore}>
      {actions ? <div className="git-history-toolbar">{actions}</div> : null}
      {state.stale && !state.error ? <div className="git-history-stale">New history may be available</div> : null}
      {state.error ? <div className="object-history-error" role="alert">{state.error}</div> : null}
      {loading ? <ProgressIndicator label="Loading history…" className="git-history-progress" /> : null}
      {!loading && state.entries.length === 0 && !state.error ? <EmptyState>No committed history yet.</EmptyState> : null}
      <ol className="git-history-timeline" aria-label="Commit history">
        {state.entries.map((entry) => {
          const runLabel = agentRunHistoryLabel(entry.subject)
          const agentRunLabel = runLabel ?? agentRunRevertUndoLabel(entry.subject)
          return (
          <li className="git-history-commit" key={entry.revision}>
            <div className="git-history-rail" aria-hidden="true">
              <GitCommitVertical size={18} />
            </div>
            <article className="git-history-card">
              <div className="git-history-card-header">
                <h3>{entry.subject || 'Untitled commit'}</h3>
              </div>
              <div className="git-history-meta">
                <span>{formatLocalDate(entry.committedAt, 'dateTimeSeconds')}</span>
                <code>{entry.shortRevision}</code>
              </div>
              {agentRunLabel ? (
                <div className="git-history-agent-run">
                  <span>{agentRunLabel}</span>
                  {agentRunVaultPath ? (
                    <AgentRunRevertAction
                      vaultPath={agentRunVaultPath}
                      revision={entry.revision}
                      undo={!runLabel}
                      className="git-history-revert-run"
                      onReverted={onAgentRunReverted}
                    />
                  ) : null}
                </div>
              ) : null}
              {entry.changedFiles.length > 0 ? (
                <ul className="git-history-files" aria-label={`Changed files for ${entry.shortRevision}`}>
                  {entry.changedFiles.map((file) => (
                    <li key={`${entry.revision}:${file.status}:${file.path}`}>
                      {onOpenFileHistory ? (
                        <TextButton className="git-history-file-button" onClick={() => void onOpenFileHistory(file, entry)}>
                          {changedFileLabel(file)}
                        </TextButton>
                      ) : changedFileLabel(file)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </article>
          </li>
          )
        })}
      </ol>
      {state.hasMore ? (
        <TextButton className="git-history-load-more" disabled={loadingMore} onClick={() => void onLoadOlder?.()}>
          {loadingMore ? 'Loading older commits…' : 'Load older commits'}
        </TextButton>
      ) : null}
    </section>
  )
}
