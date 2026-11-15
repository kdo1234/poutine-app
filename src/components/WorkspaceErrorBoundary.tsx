import { Component, type ErrorInfo, type ReactNode } from 'react'
import { appNoticeDetailsText, panelRenderErrorNotice } from '../domain/appNotices'
import { emitInvariantProbe } from '../platform/invariantProbe'
import { nextUserErrorRef, recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { NoticeCard } from './NoticeCard'
import { TextButton } from './TextButton'
import { diagnosticStack } from '../domain/limits'

/**
 * The workspace's one error boundary (docs/ui-component-strategy.md, Workspace Error
 * Boundary). A throw while rendering below it — typically a read-model query on an
 * index that failed — shows a recoverable state instead of unmounting the whole React
 * tree (a blank app). The workspace variant shows Reload index. The panel variant, one
 * per panel in the outlet, shows the R7 runtime-error notice and retries that panel only.
 */

type WorkspaceErrorBoundaryProps = {
  children: ReactNode
  /** Where the boundary sits, for diagnostics ("app-shell", "workspace-panels", a panel id). */
  region: string
  /** Workspace variant: reopen or rebuild the vault index, then render the children again. */
  onReloadIndex?: () => unknown
  /** `panel`: the outlet wraps one panel, shared header included. Default is a workspace region. */
  variant?: 'workspace' | 'panel'
}

type WorkspaceErrorBoundaryState = {
  error: Error | null
  reloading: boolean
  ref: string | null
}

function asError(error: unknown) {
  return error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown render error')
}

export class WorkspaceErrorBoundary extends Component<WorkspaceErrorBoundaryProps, WorkspaceErrorBoundaryState> {
  state: WorkspaceErrorBoundaryState = { error: null, reloading: false, ref: null }

  private caughtRef: string | null = null

  static getDerivedStateFromError(error: unknown): Partial<WorkspaceErrorBoundaryState> {
    return { error: asError(error) }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const failure = asError(error)
    if (this.props.variant === 'panel' && !this.caughtRef) this.caughtRef = nextUserErrorRef()
    recordRuntimeDiagnostic({
      category: 'js',
      event: 'workspace_render_error',
      details: {
        region: this.props.region,
        message: failure.message,
        stack: diagnosticStack(failure.stack),
        componentStack: diagnosticStack(info.componentStack),
      },
    })
    emitInvariantProbe({ type: 'render-error', region: this.props.region, message: failure.message })
    if (this.caughtRef && this.state.ref !== this.caughtRef) this.setState({ ref: this.caughtRef })
  }

  private reloadIndex = async () => {
    this.setState({ reloading: true })
    try {
      await this.props.onReloadIndex?.()
    } catch (error) {
      recordRuntimeDiagnostic({ category: 'js', event: 'workspace_reload_index_failed', details: { region: this.props.region, message: asError(error).message } })
    }
    this.caughtRef = null
    this.setState({ error: null, reloading: false, ref: null })
  }

  /** The notice is the panel, so Dismiss tries it again, the same as Retry. */
  private retryPanel = () => {
    this.caughtRef = null
    this.setState({ error: null, reloading: false, ref: null })
  }

  render() {
    const { error, reloading, ref } = this.state
    if (!error) return this.props.children
    if (this.props.variant === 'panel') {
      const notice = panelRenderErrorNotice(error.message, ref ?? this.caughtRef ?? '')
      const shownRef = ref ?? this.caughtRef
      return (
        <div className="workspace-error-boundary" data-region={this.props.region} data-variant="panel">
          <NoticeCard
            title={notice.title}
            heading={notice.title}
            message={notice.message}
            reference={shownRef ?? undefined}
            action={{ label: 'Retry', onClick: this.retryPanel }}
            onCopy={() => { void navigator.clipboard?.writeText(appNoticeDetailsText({ ...notice, ref: shownRef ?? '' })) }}
            onDismiss={this.retryPanel}
          />
        </div>
      )
    }
    return (
      <div className="workspace-error-boundary" role="alert" data-region={this.props.region}>
        <p className="workspace-error-boundary-title">Something went wrong</p>
        <p className="workspace-error-boundary-message">{error.message}</p>
        <TextButton onClick={() => { void this.reloadIndex() }} disabled={reloading}>
          {reloading ? 'Reloading index…' : 'Reload index'}
        </TextButton>
      </div>
    )
  }
}
