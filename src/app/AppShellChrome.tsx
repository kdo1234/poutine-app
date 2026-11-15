import { type CSSProperties, useMemo } from 'react'
import { reindexVaultAction } from './actions/vaultActions'
import { openObjectAction } from './actions/objectActions'
import { shellCallbacks } from './actions/shellActions'
import { AssistantRuntimeBoundary } from '../components/AssistantRuntimeBoundary'
import { WorkspaceTabs } from '../components/WorkspaceTabs'
import { WorkspaceErrorBoundary } from '../components/WorkspaceErrorBoundary'
import { NoVaultEmptyState } from '../components/NoVaultEmptyState'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { Sidebar } from './Sidebar'
import { AppOverlays } from './AppOverlays'
import { DeviceClassContext } from './deviceClassContext'
import { SemanticIndexNoticeContext } from './semanticIndexNoticeContext'
import { EvalRuntimeProvider } from './contexts/EvalRuntimeContext'
import { ChatRuntimeProvider } from './contexts/ChatRuntimeContext'
import { KeyboardShortcutsProvider } from './contexts/KeyboardShortcutsContext'
import { NavigationProvider } from './contexts/NavigationContext'
import { ObjectLinkMenuListener } from '../components/ObjectLinkMenuListener'
import type { NavigationApi } from './contexts/NavigationContextTypes'
import { RecordActionsProvider } from './contexts/RecordActionsContext'
import { PanelKitProvider } from './contexts/PanelHelpersContext'
import { ReferencesBridgeProvider } from './contexts/ReferencesContext'
import { VaultRecordsBridgeProvider } from './contexts/VaultRecordsContext'
import { VaultDraftsBridgeProvider } from './contexts/VaultDraftsContext'
import { ProgressIndicator } from '../components/FormAtoms'
import { cx } from './uiText'
import { sidebarAutoWidthFromContent } from './appState'
import { restartApp, chooseOpenPanelOption } from './appUiHelpers'
import { sidebarCreateLabel } from './appHelpers'
import { runPageFind } from './panelFind'
import type { AppShellChromeBag, AppShellChromeOpenPanelOption } from './appShellChromeProps'
import { appLoadingLabel, workspaceReadyAttribute } from './appLoadingLabel'
import { LearnActivityRecorder } from '../learn/activity/LearnActivityRecorder'

/**
 * Chrome (provider stack + main layout) extracted from AppShell during wave 10.
 * Holds zero state; all props flow from AppShellInner. The single `c` (chrome)
 * prop bag keeps the JSX terse without rewriting any wiring.
 */
export interface AppShellChromeProps {
  c: AppShellChromeBag
}

export function AppShellChrome({ c }: AppShellChromeProps) {
  const appLoadingMessage = appLoadingLabel(c)
  const cb = useMemo(() => shellCallbacks(c.navActions), [c.navActions])
  const navigationValue: NavigationApi = {
    openObjectKindPanel: cb.openObjectKindPanel,
    openObjectLinkMenu: cb.openObjectLinkMenu,
    openNamedObjectDraft: c.openNamedObjectDraft,
    openRawObjectText: cb.openRawObjectText,
    openReportComparePanel: cb.openReportComparePanel,
    navActions: c.navActions,
    setFocusedWorkspacePanelId: c.setFocusedWorkspacePanelId,
  }

  return (
    <DeviceClassContext.Provider value={c.deviceClass}>
    <SemanticIndexNoticeContext.Provider value={c.semanticIndexNotice}>
    <EvalRuntimeProvider taskEval={c.taskEval}>
    {c.taskEvalHost}
    <ChatRuntimeProvider assistantAdapter={c.assistantAdapter} saveManyObjectMutations={c.saveManyObjectMutations} deleteGatePorts={c.deleteGatePorts} runDeleteSet={cb.runDeleteSet} archiveTargets={c.archiveTargets} openDeleteLinker={cb.openDeleteLinker} deleteOperationPorts={c.deleteOperationPorts}>
    <KeyboardShortcutsProvider
      runAppCommand={cb.runAppCommand}
      runPageFind={runPageFind}
      focusedWorkspacePanelId={c.focusedWorkspacePanelId}
      activeRightWorkspaceTabIds={c.activeRightWorkspaceTabIds}
      activeWorkspaceTabId={c.activeWorkspaceTabId}
      visibleWorkspacePanelIds={c.visibleWorkspacePanelIds}
      panelFindState={c.panelFindState}
      setPanelFindState={c.setPanelFindState}
      setFocusedWorkspacePanelId={c.setFocusedWorkspacePanelId}
      panelFindInputRefs={c.panelFindInputRefs}
    >
    <ReferencesBridgeProvider
      personCurrentId={c.personCurrentId}
      personReferenceLabel={c.personReferenceLabel}
      personLookupUnavailableMessage={c.personLookupUnavailableMessage}
    >
    <VaultRecordsBridgeProvider
      recordForPanel={c.recordForPanel}
      panelPersonName={c.panelPersonName}
      panelProjectName={c.panelProjectName}
      taskEditorDraft={c.taskEditorDraft}
      rawPathForObject={c.rawPathForObject}
      transcriptProjectDraftValue={c.transcriptProjectDraftValue}
      transcriptTaskDraftValue={c.transcriptTaskDraftValue}
      transcriptProjectIdFor={c.transcriptProjectIdFor}
      transcriptTaskIdFor={c.transcriptTaskIdFor}
      projectParticipantIdsFor={c.projectParticipantIdsFor}
      personPanelId={c.personPanelId}
      compareTasksBySequence={c.compareTasksBySequence}
      compareNotesByTaskSequence={c.compareNotesByTaskSequence}
    >
    <VaultDraftsBridgeProvider
      editorStates={c.editorStates}
    >
    <PanelKitProvider
      renderObjectHeaderActions={c.renderObjectHeaderActions}
      renderObjectHeaderMeta={c.renderObjectHeaderMeta}
      renderPanelExpandAction={c.renderPanelExpandAction}
      renderPanelFindBar={c.renderPanelFindBar}
      rawButton={c.rawButton}
      renderRelatedNewButton={c.renderRelatedNewButton}
      renderRelatedSection={c.renderRelatedSection}
      renderRelatedObjectsSection={c.renderRelatedObjectsSection}
      renderSchemaInput={c.renderSchemaInput}
      renderReferenceOpenButton={c.renderReferenceOpenButton}
      objectReferenceLabel={c.objectReferenceLabel}
      renderPeopleObjectReferenceInput={c.renderPeopleObjectReferenceInput}
      dictatePersonIntoField={c.dictatePersonIntoField}
      addPeopleToField={cb.addPeopleToField}
      removePersonFromField={cb.removePersonFromField}
      transcription={c.transcription}
    >
    <AssistantRuntimeBoundary adapter={c.assistantAdapter} vaultPath={c.vaultPath} preferredNewChatId={c.preferredNewChatId} onOpenObjectReference={(id, mode) => openObjectAction(c.navActions, id, mode)} objectReferenceLabel={c.objectReferenceLabel} objectReferenceExists={c.objectReferenceExists}>
    <NavigationProvider {...navigationValue}>
    <ObjectLinkMenuListener />
    <RecordActionsProvider {...c.recordActions}>
    <LearnActivityRecorder />
    <div
      className={cx('app-shell', c.sidebarCollapsed && 'sidebar-collapsed', c.isPhone && 'app-shell-phone')}
      data-theme={c.resolvedTheme}
      data-device-class={c.deviceClass}
      data-workspace-ready={workspaceReadyAttribute(c.workspaceReady)}
      data-layout-density={c.layoutDensity}
      data-compact-width={c.ipadCompactWidth ? 'true' : undefined}
      style={{
        '--sidebar-width': `${c.sidebarWidth}px`,
        '--scaled-sidebar-width': `${c.sidebarWidth}px`,
        '--collapsed-sidebar-width': `${44 * Number(c.fontScale || 1)}px`,
        '--app-font-scale': c.fontScale,
      } as CSSProperties}
    >
      <Sidebar
        windowFullScreen={c.windowFullScreen} sidebarClockNow={c.sidebarClockNow}
        gitBranch={c.gitBranch} poutineIconSrc={c.poutineIconSrc}
        sidebarCollapsed={c.sidebarCollapsed} setSidebarCollapsed={c.setSidebarCollapsed}
        onAutoSidebarWidthChange={c.isPhone ? undefined : (width) => c.setSidebarWidth(sidebarAutoWidthFromContent(width, c.layoutDensity))}
        phoneMenuOpen={c.phoneMenuOpen} setPhoneMenuOpen={c.setPhoneMenuOpen}
        activeWorkspaceSection={c.activeWorkspaceSection}
        activeWorkspaceTabId={c.activeWorkspaceTabId}
        activeRightWorkspaceTabIds={c.activeRightWorkspaceTabIds}
        primaryNavItems={c.primaryNavItems}
        visibleUtilityNavRows={c.visibleUtilityNavRows}
        workspaceSectionMeta={c.workspaceSectionMeta}
        settingsSidebarItem={c.settingsSidebarItem}
        openWorkspaceSection={cb.openWorkspaceSection} openUtilityPanel={cb.openUtilityPanel}
        openEvalPanel={cb.openEvalPanel} openSidebarListTabMenu={cb.openSidebarListTabMenu}
        openSidebarTabMenu={cb.openSidebarTabMenu} openCloseTabsMenu={cb.openCloseTabsMenu}
        openTabOverview={() => cb.openUtilityPanel('tabs')}
        tabOverviewDisabled={c.phoneTabOverviewPanels.length === 0}
        runSidebarNewAction={cb.runSidebarNewAction}
        sidebarCreateLabel={sidebarCreateLabel}
        windowPinned={c.windowPinned} toggleWindowPinned={cb.toggleWindowPinned}
        advancedMode={c.advancedMode} toggleAppMode={cb.toggleAppMode} restartApp={() => restartApp({ showAppError: c.showAppError })}
        navActions={c.navActions} currentVaultName={c.currentVaultName} runAppCommand={cb.runAppCommand}
        browserExtensionActions={c.browserExtensionActions}
        browserExtensionStatus={c.browserExtensionStatus}
        openBrowserExtensionInstaller={cb.openBrowserExtensionInstaller}
        macShareExtensionAction={c.macShareExtensionAction}
        openMacShareExtensionInstaller={cb.openMacShareExtensionInstaller}
        activeModelUsageLabel={c.activeModelUsageLabel}
        openCommandPalette={() => c.setCommandPaletteOpen(true)}
      />

      <main className="main-area" data-theme={c.resolvedTheme}>
        <WorkspaceErrorBoundary region="workspace-panels" onReloadIndex={() => reindexVaultAction(c.navActions)}>
          {c.unavailableVaultFolder ? (
            <NoVaultEmptyState runAppCommand={cb.runAppCommand} unavailableFolder={c.unavailableVaultFolder} />
          ) : (
            <WorkspaceTabs
              deps={c.workspaceTabsDeps}
              emptyState={c.vaultPath === noVaultSelectedLabel ? <NoVaultEmptyState runAppCommand={cb.runAppCommand} /> : undefined}
            />
          )}
        </WorkspaceErrorBoundary>
      </main>

      <AppOverlays
        workspaceOverlayMenusDeps={c.workspaceOverlayMenusDeps}
        listFilterControlsProps={c.listFilterControlsProps}
        commandPaletteOpen={c.commandPaletteOpen} setCommandPaletteOpen={c.setCommandPaletteOpen}
        commandPaletteItemsForQuery={c.commandPaletteItemsForQuery}
        commandPaletteSemanticItemsForQuery={c.commandPaletteSemanticItemsForQuery}
        runAppCommand={cb.runAppCommand}
        quickEntryRequest={c.quickEntryRequest}
        quickEntryWaiting={c.quickEntryWaiting}
        quickEntryDictation={c.quickEntryDictation}
        finishQuickEntryRequest={c.finishQuickEntryRequest}
        saveManyObjectMutations={c.saveManyObjectMutations}
        projectRecords={c.records.project}
        copyText={c.copyText}
        browserExtensionNotice={c.browserExtensionNotice}
        setBrowserExtensionNotice={c.setBrowserExtensionNotice}
        openBrowserExtensionTarget={cb.openBrowserExtensionTarget}
        openMacShareExtensionTarget={cb.openMacShareExtensionTarget}
        openPanelMenu={c.openPanelMenu} setOpenPanelMenu={c.setOpenPanelMenu}
        chooseOpenPanelOption={(option: AppShellChromeOpenPanelOption) => chooseOpenPanelOption(option, { openPanelMenu: c.openPanelMenu, setOpenPanelMenu: c.setOpenPanelMenu })}
        phoneNavItems={c.phoneNavItems} activePhoneSection={c.activePhoneSection}
        phoneMenuOpen={c.phoneMenuOpen} setPhoneMenuOpen={c.setPhoneMenuOpen}
        currentVaultName={c.currentVaultName} gitBranch={c.gitBranch} navActions={c.navActions}
        activeModelUsageLabel={c.activeModelUsageLabel}
        advancedMode={c.advancedMode}
        visibleUtilityNavRows={c.visibleUtilityNavRows}
        settingsSidebarItem={c.settingsSidebarItem}
        toggleAppMode={cb.toggleAppMode}
        openUtilityPanel={cb.openUtilityPanel}
        openEvalPanel={cb.openEvalPanel}
        openCloseTabsMenu={cb.openCloseTabsMenu}
        openTabOverview={() => cb.openUtilityPanel('tabs')}
        tabOverviewDisabled={c.phoneTabOverviewPanels.length === 0}
      />
      {appLoadingMessage ? (
        <div className="app-loading-indicator">
          <ProgressIndicator label={appLoadingMessage} />
        </div>
      ) : null}
    </div>
    </RecordActionsProvider>
    </NavigationProvider>
    </AssistantRuntimeBoundary>
    </PanelKitProvider>
    </VaultDraftsBridgeProvider>
    </VaultRecordsBridgeProvider>
    </ReferencesBridgeProvider>
    </KeyboardShortcutsProvider>
    </ChatRuntimeProvider>
    </EvalRuntimeProvider>
    </SemanticIndexNoticeContext.Provider>
    </DeviceClassContext.Provider>
  )
}
