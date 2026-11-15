// Barrel of `make*` factories consumed by AppShell. Re-exports keep AppShell's
// import list short. Tree-shaking is unaffected since each `export {}` line
// names a specific symbol.
export { makePanelRenderHelpers } from './panelRenderHelpers'
export { makeCloseWorkspacePanels, makeRetargetEvalPanel } from './panelLifecycle'
export { makeOpenCalendarDayContextMenu } from './calendarMenu'
export { makeCreateWorkspaceTask } from './createWorkspaceTask'
export { makeRenderPanelShell } from './renderPanelShell'
export { makePanelIconHelpers } from './panelIconHelpers'

export { useQuickEntryQueue } from './quickEntryQueue'
export { makePanelFindHelpers,  } from './panelFind'
export { makeSlashReferenceResolver } from './slashReferenceResolver'
export { makePeopleArrayActions } from './peopleArrayActions'
export { makeWorkspacePanelChrome } from './workspacePanelTitle'
export { makeListMetaHelpers } from './listMetaBuilders'
export {  type RawPanelActionDeps } from './rawObjectTarget'
export { makeFocusedPanelCommands } from './focusedPanelCommands'
export { makeOpenCloseTabsMenu } from './workspaceTabMenus'
export { makeDockItemFactories, makeListBodyBuilders, makeListPanelInstanceFactories } from './listPanelBodies'
export { makeObjectChatActions } from './objectChatActions'
export { makeOpenObjectDraftHelpers } from './openObjectDraftHelpers'
export { makeObjectStateHelpers } from './objectStateHelpers'
export { makePersonProjectDraftHelpers } from './personProjectDraftHelpers'
export { makeRawPanelHelpers } from './rawPanelHelpers'
export { makeObjectPinDeleteActions } from './objectPinDeleteActions'
export { makeTaskSnoozeActions } from './taskSnoozeActions'
export { makeTranscriptPanelHelpers } from './transcriptPanelHelpers'
export { makeCrud } from './makeRecordActions'
export {  buildRecordOrchestratorsFromFlat } from './buildRecordOrchestrators'
export { buildRecordActions } from './buildRecordActions'
export {  buildWorkspacePanelOutletDepsFromFlat } from './buildWorkspacePanelOutletDeps'
export { buildAppShellChromeProps } from './appShellChromeProps'
// Wave 11 additions
export { makePanelOpeners } from './useAppShellPanelOpeners'
export { makeObjectReferenceExists, makeObjectReferenceLabel,  noteFromChatMessageClip } from './objectReferenceLabel'
export { makeOpenPanelMenuHandlers } from './openPanelMenuHandlers'
export { makeRunAppAction } from './makeRunAppAction'
export {
  makeToggleAppMode, makeSettingsActions, makeReloadVaultFromDisk,
  makeSelectedObjectIdActions, makeChatCreationContext, makeTaskDraftActions,
  makeRawPathForObject, makeOpenRawObjectText, makeOpenVaultSearchForText,
  makeClearObjectEditorState, copyText, showDeleteBlocked, isObjectContextMenuTarget,
} from './appShellMiscHelpers'
export {
  buildChatContextControlsProps, buildListFilterControlsProps,
   buildWorkspaceTabsDeps, buildWorkspaceOverlayMenusDeps,
} from './buildAppShellDepsBags'
export { makeTranscriptTaskSuggestionActions } from './transcriptTaskSuggestionActions'
export { setupWorkspaceObjectMutationCoordinator } from './workspaceObjectMutationCoordinatorSetup'
export { confirmCloseWithLostEdits } from './closeWithLostEdits'
