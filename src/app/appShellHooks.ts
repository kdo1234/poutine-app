// Barrel of AppShell-only hooks extracted during wave 10/11. Re-exporting keeps
// the import list at the top of AppShell.tsx short.
export { useAppShellForwardRefs } from './useAppShellForwardRefs'
export { useAppSettingsBoot } from './useAppSettingsBoot'
export { useAppShellSideEffects } from './useAppShellSideEffects'
export { usePoutineTestBridge } from './usePoutineTestBridge'
export { useAppShellLocalState } from './useAppShellLocalState'
export { useCalendarMemos } from './useCalendarMemos'
export { currentUserDraftState, vaultSettingsDirty } from './currentUserDraft'
export { useAiTaskHelpersWithRefs } from './useAiTaskHelpersWithRefs'
export { useResetViewState } from './useResetViewState'
export { useWorkspacePanelAutosave } from './useWorkspacePanelAutosave'
export { useAppNoticeWorkspaceOwners } from './appNoticeStore'
export { useDeviceAppMode } from './useDeviceAppMode'
