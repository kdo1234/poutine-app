import { memo, Suspense, type ComponentType, type ReactNode } from 'react'
import { PanelSaveHoldNotice } from './PanelSaveHoldNotice'
import { WorkspaceErrorBoundary } from './WorkspaceErrorBoundary'
import type { BrowserPanelDeps } from './panels/BrowserPanel'
import type { ChatPanelDeps } from './panels/ChatPanel'
import { ListPanel, type ListPanelDeps } from './panels/ListPanel'
import type { UtilityPanelDeps } from './panels/UtilityPanel'
import type { WelcomePanelDeps } from './panels/WelcomePanel'
import type { EvalPanelDeps } from './panels/EvalPanel'
import type { RawPanelDeps } from './panels/RawPanel'
import { BrowserPanel, ChatPanel, DatePanel, EvalPanel, RawPanel, ReportComparePanel, UtilityPanel, WelcomePanel } from './lazyPanels'
import type { DatePanelDeps } from './panels/DatePanel'
import { CurrentPanelIdProvider } from '../menu/menuActionRegistry'
import { ProgressIndicator } from './FormAtoms'
import * as lazyEditors from './lazyEditors'
import type { useObjectHistory } from './useObjectHistory'
import type { WorkspacePanel } from '../app/types'
import { objectKindPanelComponent } from '../app/kindPanels.generated'
import { isObjectWorkspacePanel, type ObjectWorkspacePanel } from '../platform/objectPanelIdentity'
import type { ActionRegistry } from '../app/actions/actionRegistry'
import { runPanelAction } from '../app/panelLifecycle'

const { ObjectHistoryPanel } = lazyEditors

export interface WorkspacePanelOutletDeps {
  chat: ChatPanelDeps
  list: ListPanelDeps
  utility: UtilityPanelDeps
  eval: EvalPanelDeps
  raw: RawPanelDeps
  date: DatePanelDeps
  objectHistory: ReturnType<typeof useObjectHistory> & {
    resolvedTheme: 'dark' | 'light'
    navActions: ActionRegistry
  }
  welcome: WelcomePanelDeps
  browser: BrowserPanelDeps
}

/**
 * Single render-tree component that owns the workspace-panel dispatch for
 * every WorkspacePanel kind. Object panels are dispatched through
 * objectKindPanelComponent(kind); the remaining non-object panels route
 * to dedicated per-kind components under `panels/` that receive their
 * App-local closures through the typed `deps` bag.
 */
function WorkspacePanelOutletInner({
  panel,
  deps,
}: {
  panel: WorkspacePanel
  deps: WorkspacePanelOutletDeps
}): ReactNode {
  return (
    <WorkspaceErrorBoundary key={panel.id} variant="panel" region={panel.id}>
      <CurrentPanelIdProvider panelId={panel.id} vaultId={panel.vaultId}>
        <PanelSaveHoldNotice panelId={panel.id} />
        <WorkspacePanelBody panel={panel} deps={deps} />
      </CurrentPanelIdProvider>
    </WorkspaceErrorBoundary>
  )
}

function WorkspacePanelBody({
  panel,
  deps,
}: {
  panel: WorkspacePanel
  deps: WorkspacePanelOutletDeps
}): ReactNode {
  if (isObjectWorkspacePanel(panel)) {
    const PanelComponent = objectKindPanelComponent(panel.type) as ComponentType<{ panel: ObjectWorkspacePanel }>
    // Keyed by panel id (APP-2): a tab group that switches between two objects of one kind
    // mounts each object's panel afresh, so no panel UI state (a view mode, an open sheet) or
    // editor carries from one object to the other.
    return <LazyPanelBoundary><PanelComponent key={panel.id} panel={panel} /></LazyPanelBoundary>
  }

  switch (panel.type) {
    case 'welcome':
      return <LazyPanelBoundary><WelcomePanel deps={deps.welcome} /></LazyPanelBoundary>
    case 'chat':
      return <LazyPanelBoundary><ChatPanel panel={panel} deps={deps.chat} /></LazyPanelBoundary>
    case 'list':
      return <ListPanel panel={panel} deps={deps.list} />
    case 'utility':
      return <LazyPanelBoundary><UtilityPanel panel={panel} deps={deps.utility} /></LazyPanelBoundary>
    case 'browser':
      return <LazyPanelBoundary><BrowserPanel panel={panel} deps={deps.browser} /></LazyPanelBoundary>
    case 'eval':
      return <LazyPanelBoundary><EvalPanel panel={panel} deps={deps.eval} /></LazyPanelBoundary>
    case 'raw':
      return <LazyPanelBoundary><RawPanel panel={panel} deps={deps.raw} /></LazyPanelBoundary>
    case 'report-compare':
      return <LazyPanelBoundary><ReportComparePanel key={panel.id} panel={panel} /></LazyPanelBoundary>
    case 'object-history': {
      const state = deps.objectHistory.objectHistoryPanelState(panel.id)
      const isCurrentHistory = state?.kind === panel.kind && state.id === panel.objectId && state.filePath === panel.filePath
      if (!state || !isCurrentHistory) {
        return <ProgressIndicator label="Loading history…" className="object-history-panel lazy-panel-placeholder" />
      }
      return (
        <Suspense fallback={<ProgressIndicator label="Loading history…" className="object-history-panel lazy-panel-placeholder" />}>
          <ObjectHistoryPanel
            embedded
            title={state.title}
            filePath={state.filePath}
            theme={deps.objectHistory.resolvedTheme}
            entries={state.entries}
            leftRevision={state.leftRevision}
            rightRevision={state.rightRevision}
            leftContent={state.versions[state.leftRevision] ?? ''}
            rightContent={state.versions[state.rightRevision] ?? ''}
            loading={state.loading}
            loadingMore={state.loadingMore}
            hasMore={state.hasMore}
            stale={state.stale}
            error={state.error}
            restoreDisabled={Boolean(deps.objectHistory.objectHistoryRestoreDisabledReason(state))}
            restoreDisabledReason={deps.objectHistory.objectHistoryRestoreDisabledReason(state)}
            restoreBlocked={state.restoreStatus === 'dirty'}
            onClose={() => {
              deps.objectHistory.closeObjectHistoryPanel(panel.id)
              runPanelAction(deps.objectHistory.navActions, 'panel.close', panel.id)
            }}
            onSelectLeft={(revision) => deps.objectHistory.selectObjectHistoryVersion(panel.id, 'left', revision)}
            onSelectRight={(revision) => deps.objectHistory.selectObjectHistoryVersion(panel.id, 'right', revision)}
            onRestore={(revision) => void deps.objectHistory.restoreObjectHistoryVersion(panel.id, revision)}
            onRestoreAfterSave={(revision) => void deps.objectHistory.restoreObjectHistoryVersionAfterSave(panel.id, revision)}
            onLoadOlder={() => void deps.objectHistory.loadOlderObjectHistoryVersions(panel.id)}
            onShowChanges={() => deps.objectHistory.showObjectHistoryChanges(panel.id)}
          />
        </Suspense>
      )
    }
    case 'date':
      return <LazyPanelBoundary><DatePanel panel={panel} deps={deps.date} /></LazyPanelBoundary>
    default:
      return null
  }
}

/** Loader for a lazily loaded panel chunk (`lazyPanels.ts`). */
function LazyPanelBoundary({ children }: { children: ReactNode }) {
  return <Suspense fallback={<ProgressIndicator label="Loading…" className="lazy-panel-placeholder" />}>{children}</Suspense>
}

export const WorkspacePanelOutlet = memo(WorkspacePanelOutletInner)
