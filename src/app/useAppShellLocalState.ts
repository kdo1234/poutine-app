import { useLayoutEffect, useRef, useState } from 'react'
import { emptySession } from '../data/sample'
import { defaultLayoutDensityForDeviceClass, defaultSidebarWidthForLayoutDensity, defaultWorkspaceSplitPercent } from './appState'
import { getDeviceClass } from './deviceClass'
import { initialActiveWorkspaceTabId, initialWorkspacePanels } from './runtimeConfig'
import {
  defaultOfficialTaskExtractorConfig,
  serializeOfficialTaskExtractorConfig,
  type OfficialTaskExtractorConfig,
} from '../services/taskExtractorConfig'
import type { SelectedObjectIds } from '../domain/types'
import type {
  BackgroundJob,
  OpenPanelMenuState,
  WorkspacePanel,
  WorkspaceSection,
  WorkspaceTabGroup,
} from './types'
import type { ObjectAutosaveTimerEntry } from './useObjectDraft'
import { createLocalObjectMergeHints } from '../services/localObjectMergeHints'
import { useSystemTextScale } from './useSystemTextScale'

/**
 * Wave 11 extraction: bundles the AppShell-local useState/useRef slots that
 * aren't already owned by a dedicated hook (sidebar, workspace tabs/panels,
 * drag state, command palette, recovery, chat scroll targets, find state,
 * autosave + DOM refs, etc.). Returns a flat record so AppShell can destructure.
 */
export function useAppShellLocalState() {
  const deviceClass = getDeviceClass()
  const defaultLayoutDensity = defaultLayoutDensityForDeviceClass(deviceClass)
  const [selectedObjectIds, setSelectedObjectIds] = useState<SelectedObjectIds>({})
  const [, setMarkdownDraft] = useState(emptySession.raw)
  const [layoutDensity, setLayoutDensity] = useState(defaultLayoutDensity)
  const [fontScalePercent, setFontScalePercent] = useState(0)
  const systemTextScale = useSystemTextScale()

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(defaultSidebarWidthForLayoutDensity(defaultLayoutDensity))
  const [workspaceSplitPercent, setWorkspaceSplitPercent] = useState(defaultWorkspaceSplitPercent)
  const [workspaceGroupShares, setWorkspaceGroupShares] = useState<number[]>([])
  const [activeWorkspaceSection, setActiveWorkspaceSection] = useState<WorkspaceSection>('chats')
  const [workspacePanels, setWorkspacePanels] = useState<WorkspacePanel[]>(initialWorkspacePanels)
  const [activeWorkspaceTabId, setActiveWorkspaceTabId] = useState(initialActiveWorkspaceTabId)
  const [rightWorkspaceTabGroups, setRightWorkspaceTabGroups] = useState<string[][]>([])
  const [activeRightWorkspaceTabIds, setActiveRightWorkspaceTabIds] = useState<string[]>([])
  const [expandedWorkspacePanelId, setExpandedWorkspacePanelId] = useState('')
  const [restoredChatPanelIds, setRestoredChatPanelIds] = useState<Set<string>>(new Set())
  const [draggedWorkspaceTabId, setDraggedWorkspaceTabId] = useState('')
  const [tabDropPreviewGroup, setTabDropPreviewGroup] = useState<WorkspaceTabGroup | ''>('')

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [recoveryMessage, setRecoveryMessage] = useState('')
  const [focusedWorkspacePanelId, setFocusedWorkspacePanelId] = useState(initialActiveWorkspaceTabId)
  const [openPanelMenu, setOpenPanelMenu] = useState<OpenPanelMenuState>(null)
  const [panelFindState, setPanelFindState] = useState<Record<string, { open: boolean; query: string }>>({})
  const [chatMessageScrollTargets, setChatMessageScrollTargets] = useState<Record<string, string>>({})
  const [settingsSavedMessage, setSettingsSavedMessage] = useState('')
  const [phoneMenuOpen, setPhoneMenuOpen] = useState(false)
  const [officialTaskExtractorConfig, setOfficialTaskExtractorConfig] =
    useState<OfficialTaskExtractorConfig>(defaultOfficialTaskExtractorConfig)
  const [officialTaskExtractorTomlDraft, setOfficialTaskExtractorTomlDraft] =
    useState(serializeOfficialTaskExtractorConfig(defaultOfficialTaskExtractorConfig))
  const [backgroundJobs, setBackgroundJobs] = useState<BackgroundJob[]>([])

  const objectAutosaveTimersRef = useRef<Record<string, ObjectAutosaveTimerEntry>>({})
  const localObjectMergeHintsRef = useRef(createLocalObjectMergeHints())
  const workspacePanelsRef = useRef<WorkspacePanel[]>([])
  const rightWorkspaceTabGroupsRef = useRef<string[][]>(rightWorkspaceTabGroups)
  const activeRightWorkspaceTabIdsRef = useRef<string[]>(activeRightWorkspaceTabIds)
  const activeWorkspaceTabIdRef = useRef(activeWorkspaceTabId)
  const focusedWorkspacePanelIdRef = useRef(focusedWorkspacePanelId)
  const workspaceTabsRef = useRef<HTMLElement | null>(null)
  const workspaceTabGroupsRef = useRef<HTMLDivElement | null>(null)
  const panelFindInputRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const workspaceSplitResizeRef = useRef<{ bounds: DOMRect; dividerIndex: number; pointerId: number; startShares: number[]; startX: number } | null>(null)
  const workspaceTabPointerDragRef = useRef<{ tabId: string; startX: number; startY: number; dragging: boolean } | null>(null)
  const openPanelMenuTimerRef = useRef<number | null>(null)
  const openPanelMenuPointerRef = useRef<{ itemId: string; startX: number; startY: number } | null>(null)
  const suppressNextTabClickRef = useRef('')
  const selectedModelChangedBeforeSettingsLoadRef = useRef(false)
  const transcriptBackendChangedBeforeSettingsLoadRef = useRef(false)
  const transcriptLanguageChangedBeforeSettingsLoadRef = useRef(false)
  const transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef = useRef(false)
  const saveWorkspacePanelDraftRef = useRef<(panel: WorkspacePanel) => unknown>(() => undefined)
  const pairsPanelRef = useRef<HTMLElement | null>(null)
  const jobsPanelRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    rightWorkspaceTabGroupsRef.current = rightWorkspaceTabGroups
    activeRightWorkspaceTabIdsRef.current = activeRightWorkspaceTabIds
    activeWorkspaceTabIdRef.current = activeWorkspaceTabId
    focusedWorkspacePanelIdRef.current = focusedWorkspacePanelId
  }, [activeRightWorkspaceTabIds, activeWorkspaceTabId, focusedWorkspacePanelId, rightWorkspaceTabGroups])

  return {
    selectedObjectIds, setSelectedObjectIds,
    setMarkdownDraft,
    layoutDensity, setLayoutDensity,
    fontScalePercent, setFontScalePercent, systemTextScale,
    sidebarCollapsed, setSidebarCollapsed,
    sidebarWidth, setSidebarWidth,
    workspaceSplitPercent, setWorkspaceSplitPercent,
    workspaceGroupShares, setWorkspaceGroupShares,
    activeWorkspaceSection, setActiveWorkspaceSection,
    workspacePanels, setWorkspacePanels,
    activeWorkspaceTabId, setActiveWorkspaceTabId,
    rightWorkspaceTabGroups, setRightWorkspaceTabGroups,
    activeRightWorkspaceTabIds, setActiveRightWorkspaceTabIds,
    expandedWorkspacePanelId, setExpandedWorkspacePanelId,
    restoredChatPanelIds, setRestoredChatPanelIds,
    draggedWorkspaceTabId, setDraggedWorkspaceTabId,
    tabDropPreviewGroup, setTabDropPreviewGroup,
    commandPaletteOpen, setCommandPaletteOpen,
    recoveryMessage, setRecoveryMessage,
    focusedWorkspacePanelId, setFocusedWorkspacePanelId,
    openPanelMenu, setOpenPanelMenu,
    panelFindState, setPanelFindState,
    chatMessageScrollTargets, setChatMessageScrollTargets,
    settingsSavedMessage, setSettingsSavedMessage,
    phoneMenuOpen, setPhoneMenuOpen,
    officialTaskExtractorConfig, setOfficialTaskExtractorConfig,
    officialTaskExtractorTomlDraft, setOfficialTaskExtractorTomlDraft,
    backgroundJobs, setBackgroundJobs,
    objectAutosaveTimersRef,
    localObjectMergeHintsRef,
    workspacePanelsRef,
    rightWorkspaceTabGroupsRef,
    activeRightWorkspaceTabIdsRef,
    activeWorkspaceTabIdRef,
    focusedWorkspacePanelIdRef,
    workspaceTabsRef,
    workspaceTabGroupsRef,
    panelFindInputRefs,
    workspaceSplitResizeRef,
    workspaceTabPointerDragRef,
    openPanelMenuTimerRef,
    openPanelMenuPointerRef,
    suppressNextTabClickRef,
    selectedModelChangedBeforeSettingsLoadRef,
    transcriptBackendChangedBeforeSettingsLoadRef,
    transcriptLanguageChangedBeforeSettingsLoadRef,
    transcriptOnDeviceOnlyChangedBeforeSettingsLoadRef,
    saveWorkspacePanelDraftRef,
    pairsPanelRef,
    jobsPanelRef,
  }
}
