import type { Dispatch, ReactNode, SetStateAction } from 'react'
import type { WorkspaceTabsDeps } from '../components/appShellHooks'
import type { SidebarProps } from './Sidebar'
import type { AppOverlaysProps } from './AppOverlays'
import type { ChatRuntimeProviderProps } from './contexts/ChatRuntimeContext'
import type { EvalRuntimeProviderProps } from './contexts/EvalRuntimeContext'
import type { KeyboardShortcutsProviderProps } from './contexts/KeyboardShortcutsContext'
import type { NavigationApi } from './contexts/NavigationContextTypes'
import type { PanelKitApi } from './contexts/PanelHelpersContextTypes'
import type { RecordActionsProviderProps } from './contexts/RecordActionsContext'
import type { ReferencesBridgeSlice } from './contexts/ReferencesContextTypes'
import type { VaultDraftsBridgeSlice } from './contexts/VaultDraftsContextTypes'
import type { VaultRecordsBridgeSlice, VaultRecordsCoreApi } from './contexts/VaultRecordsContextTypes'
import type { DeviceClass } from './deviceClass'
import type { UnavailableVaultFolder } from './useVaultBoot'
import type { LayoutDensity, OpenPanelMenuState, WorkspaceOpenMode, WorkspaceSection } from './types'
import type { ShowAppError } from '../services/vaultFileErrorMessage'

export type AppShellChromeKey =
  | 'activeModelUsageLabel'
  | 'activePhoneSection'
  | 'activeRightWorkspaceTabIds'
  | 'activeWorkspaceSection'
  | 'activeWorkspaceTabId'
  | 'advancedMode'
  | 'assistantAdapter'
  | 'browserExtensionActions'
  | 'browserExtensionNotice'
  | 'browserExtensionStatus'
  | 'commandPaletteItemsForQuery'
  | 'commandPaletteSemanticItemsForQuery'
  | 'commandPaletteOpen'
  | 'semanticIndexNotice'
  | 'compareNotesByTaskSequence'
  | 'compareTasksBySequence'
  | 'copyText'
  | 'currentVaultName'
  | 'deviceClass'
  | 'editorStates'
  | 'dictatePersonIntoField'
  | 'finishQuickEntryRequest'
  | 'focusedWorkspacePanelId'
  | 'fontScale'
  | 'gitBranch'
  | 'isPhone'
  | 'layoutDensity'
  | 'listFilterControlsProps'
  | 'macShareExtensionAction'
  | 'unavailableVaultFolder'
  | 'objectReferenceLabel'
  | 'objectReferenceExists'
  | 'openNamedObjectDraft'
  | 'openPanelMenu'
  | 'panelFindInputRefs'
  | 'panelFindState'
  | 'panelPersonName'
  | 'panelProjectName'
  | 'personPanelId'
  | 'personCurrentId'
  | 'personLookupUnavailableMessage'
  | 'personReferenceLabel'
  | 'phoneMenuOpen'
  | 'phoneNavItems'
  | 'phoneTabOverviewPanels'
  | 'poutineIconSrc'
  | 'preferredNewChatId'
  | 'primaryNavItems'
  | 'projectParticipantIdsFor'
  | 'quickEntryRequest'
  | 'quickEntryWaiting'
  | 'rawButton'
  | 'rawPathForObject'
  | 'records'
  | 'recordActions'
  | 'renderObjectHeaderActions'
  | 'renderObjectHeaderMeta'
  | 'renderPanelExpandAction'
  | 'renderPanelFindBar'
  | 'renderPeopleObjectReferenceInput'
  | 'renderReferenceOpenButton'
  | 'renderRelatedNewButton'
  | 'renderRelatedObjectsSection'
  | 'renderRelatedSection'
  | 'renderSchemaInput'
  | 'resolvedTheme'
  | 'navActions'
  | 'saveManyObjectMutations'
  | 'setBrowserExtensionNotice'
  | 'setCommandPaletteOpen'
  | 'setFocusedWorkspacePanelId'
  | 'setOpenPanelMenu'
  | 'setPanelFindState'
  | 'setPhoneMenuOpen'
  | 'setSidebarCollapsed'
  | 'setSidebarWidth'
  | 'showAppError'
  | 'settingsSidebarItem'
  | 'sidebarClockNow'
  | 'sidebarCollapsed'
  | 'sidebarWidth'
  | 'tabLayoutPersistenceReady'
  | 'taskEditorDraft'
  | 'taskEval'
  | 'taskEvalHost'
  | 'recordForPanel'
  | 'transcriptProjectDraftValue'
  | 'transcriptProjectIdFor'
  | 'transcriptTaskDraftValue'
  | 'transcriptTaskIdFor'
  | 'transcription'
  | 'vaultPath'
  | 'visibleUtilityNavRows'
  | 'visibleWorkspacePanelIds'
  | 'windowFullScreen'
  | 'windowPinned'
  | 'workspaceOverlayMenusDeps'
  | 'workspaceReady'
  | 'workspaceSectionMeta'
  | 'workspaceTabsDeps'

export type AppShellChromeOpenPanelOption = { mode?: WorkspaceOpenMode; action?: () => void }

type ChromeOperationalProps = {
  activeWorkspaceTabId: string
  activeRightWorkspaceTabIds: string[]
  activeWorkspaceSection: WorkspaceSection
  advancedMode: boolean
  deviceClass: DeviceClass
  /** Why semantic results are unavailable (semanticIndexNoticeLabel), or null. */
  semanticIndexNotice: string | null
  focusedWorkspacePanelId: string
  fontScale: number
  gitBranch: string | null | undefined
  isPhone: boolean
  layoutDensity: LayoutDensity
  openPanelMenu: OpenPanelMenuState
  phoneMenuOpen: boolean
  phoneTabOverviewPanels: readonly unknown[]
  recordActions: Omit<RecordActionsProviderProps, 'children'>
  resolvedTheme: string
  /** The primary vault's folder could not be opened: the main area shows the reason's screen (SE2, SE3). */
  unavailableVaultFolder: UnavailableVaultFolder | null
  setCommandPaletteOpen: (open: boolean) => void
  setOpenPanelMenu: (state: OpenPanelMenuState | null) => void
  setPhoneMenuOpen: Dispatch<SetStateAction<boolean>>
  setSidebarCollapsed: Dispatch<SetStateAction<boolean>>
  setSidebarWidth: (width: number) => void
  showAppError: ShowAppError
  sidebarCollapsed: boolean
  sidebarWidth: number
  /** iPad in a narrow window: the sidebar opens over the content (ipadCompactSidebar.ts). */
  ipadCompactWidth: boolean
  tabLayoutPersistenceReady: boolean
  vaultPath: string
  visibleWorkspacePanelIds: Set<string>
  windowPinned: boolean
  workspaceReady: boolean
}

export type AppShellChromeBag =
  & ChromeOperationalProps
  & Omit<NavigationApi, 'openObjectKindPanel' | 'openObjectLinkMenu' | 'openRawObjectText' | 'openReportComparePanel'>
  & Omit<KeyboardShortcutsProviderProps, 'children' | 'runAppCommand' | 'runPageFind'>
  & ReferencesBridgeSlice
  & VaultRecordsBridgeSlice
  & Pick<VaultRecordsCoreApi, 'records'>
  & VaultDraftsBridgeSlice
  & Omit<PanelKitApi, 'addPeopleToField' | 'removePersonFromField'>
  & Pick<ChatRuntimeProviderProps, 'assistantAdapter' | 'saveManyObjectMutations' | 'deleteGatePorts' | 'archiveTargets' | 'deleteOperationPorts'>
  & Pick<EvalRuntimeProviderProps, 'taskEval'>
  & Pick<SidebarProps,
    | 'windowFullScreen'
    | 'sidebarClockNow'
    | 'poutineIconSrc'
    | 'primaryNavItems'
    | 'visibleUtilityNavRows'
    | 'workspaceSectionMeta'
    | 'settingsSidebarItem'
    | 'currentVaultName'
    | 'browserExtensionActions'
    | 'browserExtensionStatus'
    | 'macShareExtensionAction'
    | 'activeModelUsageLabel'
  >
  & Pick<AppOverlaysProps,
    | 'workspaceOverlayMenusDeps'
    | 'listFilterControlsProps'
    | 'commandPaletteOpen'
    | 'commandPaletteItemsForQuery'
    | 'commandPaletteSemanticItemsForQuery'
    | 'quickEntryRequest'
    | 'quickEntryWaiting'
    | 'quickEntryDictation'
    | 'finishQuickEntryRequest'
    | 'copyText'
    | 'browserExtensionNotice'
    | 'setBrowserExtensionNotice'
    | 'phoneNavItems'
    | 'activePhoneSection'
    | 'navActions'
  >
  & {
    taskEvalHost: ReactNode
    preferredNewChatId: string | undefined
    objectReferenceExists: (id: string) => boolean
    workspaceTabsDeps: WorkspaceTabsDeps
  }

/** Every scaffolded chrome key is a field of the bag. A missing key fails the build. */
type MissingChromeKeys = Exclude<AppShellChromeKey, keyof AppShellChromeBag>
type AssertNever<T extends never> = T
type _ChromeBagCoversKeys = AssertNever<MissingChromeKeys>

/**
 * Wave 12 extraction. The literal is checked against the chrome bag and its
 * inferred type is what AppShellChrome receives.
 */
export function buildAppShellChromeProps<const T extends AppShellChromeBag>(c: T): T {
  return c
}
