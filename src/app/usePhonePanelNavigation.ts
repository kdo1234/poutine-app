import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { ActionRegistry } from './actions/actionRegistry'
import { runPanelAction } from './panelLifecycle'
import { isPhoneDeviceClass, type DeviceClass } from './deviceClass'
import { objectListSectionForKind } from '../domain/objectListConfig'
import type { WorkspacePanel, WorkspaceSection } from './types'
import { useIOSSwipeGestures } from './useIOSSwipeGestures'
import { isTabsOverviewPanel } from './workspacePanelFilters'
import { isObjectWorkspacePanel } from '../platform/objectPanelIdentity'
import type { PanelSwipePreview } from './panelSwipePreview'
import { debugPhoneSwipe } from './phoneSwipeDiagnostics'
import { swipeTargetInGroup } from './workspaceTabGroups'

function phoneNavigationPanelIds(panels: readonly WorkspacePanel[]) {
  return panels.filter((panel) => !isTabsOverviewPanel(panel)).map((panel) => panel.id)
}

type UsePhonePanelNavigationOptions = {
  deviceClass: DeviceClass
  workspacePanels: WorkspacePanel[]
  workspacePanelsRef: MutableRefObject<WorkspacePanel[]>
  focusedWorkspacePanelId: string
  activeRightWorkspaceTabIds: string[]
  activeWorkspaceTabId: string
  workspacePanelTitle: (panel: WorkspacePanel) => string | undefined
  workspacePanelNativeIcon: (panel: WorkspacePanel) => string
  navActions: ActionRegistry
  setActiveWorkspaceTabId: Dispatch<SetStateAction<string>>
  setPhoneMenuOpen: Dispatch<SetStateAction<boolean>>
  setActiveWorkspaceSection: Dispatch<SetStateAction<WorkspaceSection>>
}

export function usePhonePanelNavigation({
  deviceClass,
  workspacePanels,
  workspacePanelsRef,
  focusedWorkspacePanelId,
  activeRightWorkspaceTabIds,
  activeWorkspaceTabId,
  workspacePanelTitle,
  workspacePanelNativeIcon,
  navActions,
  setActiveWorkspaceTabId,
  setPhoneMenuOpen,
  setActiveWorkspaceSection,
}: UsePhonePanelNavigationOptions) {
  const isPhone = isPhoneDeviceClass(deviceClass)
  const externalPhoneActivePanelId = focusedWorkspacePanelId || activeRightWorkspaceTabIds.find(Boolean) || activeWorkspaceTabId
  const [phoneCommittedActivePanelId, setPhoneCommittedActivePanelId] = useState('')
  const committedPhoneActivePanel = phoneCommittedActivePanelId
    ? workspacePanels.find((panel) => panel.id === phoneCommittedActivePanelId)
    : undefined
  const phoneActivePanel = committedPhoneActivePanel ?? workspacePanels.find((panel) => panel.id === externalPhoneActivePanelId) ?? workspacePanels[0]
  const activePhonePanelId = phoneActivePanel?.id ?? ''
  const activePhoneSection = isPhone ? phoneSectionForPanel(phoneActivePanel) : undefined
  const phoneNativeTitleRefreshKey = phoneActivePanel
    ? `${workspacePanelTitle(phoneActivePanel) ?? ''}\u0000${workspacePanelNativeIcon(phoneActivePanel)}`
    : ''
  const phoneTabOrderIds = useMemo(() => phoneNavigationPanelIds(workspacePanels), [workspacePanels])
  const [phoneSwipePreview, setPhoneSwipePreview] = useState<PanelSwipePreview | null>(null)
  const [suppressPhonePanelMotionForId, setSuppressPhonePanelMotionForId] = useState('')
  const phoneTabOrderRef = useRef<string[]>(phoneTabOrderIds)
  const phoneStackNavigationRef = useRef(false)
  const phoneSwipeTargetPanelIdRef = useRef('')

  const clearCommittedActivePanelIdSoon = useCallback(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setPhoneCommittedActivePanelId('')
    })
    return () => {
      cancelled = true
    }
  }, [])

  const clearSuppressPhonePanelMotionSoon = useCallback(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setSuppressPhonePanelMotionForId('')
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    phoneTabOrderRef.current = phoneTabOrderIds
    debugPhoneSwipe('phone_order_state', {
      ids: phoneTabOrderIds,
      activePhonePanelId,
      externalPhoneActivePanelId,
      committedPhoneActivePanelId: phoneCommittedActivePanelId,
    })
  }, [activePhonePanelId, externalPhoneActivePanelId, phoneCommittedActivePanelId, phoneTabOrderIds])

  useEffect(() => {
    if (!phoneCommittedActivePanelId) return
    const committedPanelStillOpen = workspacePanelsRef.current.some((panel) => panel.id === phoneCommittedActivePanelId)
    if (!committedPanelStillOpen) {
      debugPhoneSwipe('committed_active_cleared_missing_panel', {
        committedPhoneActivePanelId: phoneCommittedActivePanelId,
        openPanelIds: workspacePanelsRef.current.map((panel) => panel.id),
      })
      return clearCommittedActivePanelIdSoon()
    }
    if (externalPhoneActivePanelId === phoneCommittedActivePanelId) {
      phoneStackNavigationRef.current = false
      return
    }
    if (phoneStackNavigationRef.current) return
    if (externalPhoneActivePanelId && externalPhoneActivePanelId !== phoneCommittedActivePanelId) {
      debugPhoneSwipe('committed_active_cleared_external_change', {
        committedPhoneActivePanelId: phoneCommittedActivePanelId,
        externalPhoneActivePanelId,
      })
      return clearCommittedActivePanelIdSoon()
    }
  }, [clearCommittedActivePanelIdSoon, externalPhoneActivePanelId, phoneCommittedActivePanelId, workspacePanelsRef])

  useEffect(() => {
    if (!isPhone || !activePhonePanelId) return
    if (suppressPhonePanelMotionForId && suppressPhonePanelMotionForId !== activePhonePanelId) {
      return clearSuppressPhonePanelMotionSoon()
    }
    const activePanel = workspacePanelsRef.current.find((panel) => panel.id === activePhonePanelId)
    if (activePanel && isTabsOverviewPanel(activePanel)) {
      debugPhoneSwipe('active_panel_skipped_tabs_overview', { activePhonePanelId })
      return
    }
    debugPhoneSwipe('phone_active_ack', {
      activePhonePanelId,
      orderedIds: phoneTabOrderRef.current,
    })
  }, [activePhonePanelId, clearSuppressPhonePanelMotionSoon, isPhone, suppressPhonePanelMotionForId, workspacePanelsRef])

  const resolvePhoneSwipeTarget = useCallback((direction: 'back' | 'forward') => {
    const orderedIds = phoneNavigationPanelIds(workspacePanelsRef.current)
    const activeIndex = orderedIds.indexOf(activePhonePanelId)
    const externalIndex = externalPhoneActivePanelId ? orderedIds.indexOf(externalPhoneActivePanelId) : -1
    const baseIndex = activeIndex >= 0 ? activeIndex : externalIndex
    const activeTabId = baseIndex >= 0 ? orderedIds[baseIndex] : ''
    const targetPanelId = activeTabId ? swipeTargetInGroup({ tabIds: orderedIds, activeTabId }, direction) ?? '' : ''
    const nextIndex = targetPanelId ? orderedIds.indexOf(targetPanelId) : -1
    return {
      orderedIds,
      baseIndex,
      nextIndex,
      targetPanelId,
    }
  }, [activePhonePanelId, externalPhoneActivePanelId, workspacePanelsRef])

  const navigatePhoneStackOrder = useCallback((direction: 'back' | 'forward', preferredTargetPanelId = '') => {
    const resolved = resolvePhoneSwipeTarget(direction)
    const nextPanelId = preferredTargetPanelId && workspacePanelsRef.current.some((panel) => panel.id === preferredTargetPanelId)
      ? preferredTargetPanelId
      : resolved.targetPanelId
    debugPhoneSwipe('commit_requested', {
      direction,
      preferredTargetPanelId,
      orderedIds: phoneTabOrderRef.current,
      nextPanelId: nextPanelId ?? null,
      resolved,
      openPanelIds: workspacePanelsRef.current.map((panel) => panel.id),
    })
    if (!nextPanelId || !workspacePanelsRef.current.some((panel) => panel.id === nextPanelId)) {
      debugPhoneSwipe('commit_blocked_no_target', {
        direction,
        preferredTargetPanelId,
        orderedIds: phoneTabOrderRef.current,
        resolved,
        nextPanelId: nextPanelId ?? null,
      })
      return
    }
    phoneStackNavigationRef.current = true
    setSuppressPhonePanelMotionForId(nextPanelId)
    setPhoneCommittedActivePanelId(nextPanelId)
    setActiveWorkspaceTabId(nextPanelId)
    runPanelAction(navActions, 'panel.focus', nextPanelId)
    const nextPanel = workspacePanelsRef.current.find((panel) => panel.id === nextPanelId)
    if (nextPanel?.type === 'list') setActiveWorkspaceSection(nextPanel.section)
    setPhoneMenuOpen(false)
    debugPhoneSwipe('commit_applied', {
      direction,
      nextPanelId,
      nextPanelType: nextPanel?.type ?? null,
      orderedIds: phoneTabOrderRef.current,
    })
  }, [navActions, resolvePhoneSwipeTarget, setActiveWorkspaceSection, setActiveWorkspaceTabId, setPhoneMenuOpen, workspacePanelsRef])

  const updatePhoneSwipePreview = useCallback((preview: Omit<PanelSwipePreview, 'targetPanelId'> | null) => {
    if (!preview) {
      if (phoneSwipeTargetPanelIdRef.current || phoneSwipePreview) {
        debugPhoneSwipe('preview_cleared', {
          previousTargetPanelId: phoneSwipeTargetPanelIdRef.current || phoneSwipePreview?.targetPanelId || '',
        })
      }
      phoneSwipeTargetPanelIdRef.current = ''
      setPhoneSwipePreview(null)
      return
    }
    const resolved = resolvePhoneSwipeTarget(preview.direction)
    const targetPanelId = resolved.targetPanelId
    if (!targetPanelId || !workspacePanelsRef.current.some((panel) => panel.id === targetPanelId)) {
      debugPhoneSwipe('preview_blocked_no_target', {
        preview,
        orderedIds: phoneTabOrderRef.current,
        resolved,
        targetPanelId: targetPanelId ?? null,
        openPanelIds: workspacePanelsRef.current.map((panel) => panel.id),
        activePhonePanelId,
        externalPhoneActivePanelId,
        committedPhoneActivePanelId: phoneCommittedActivePanelId,
      })
      setPhoneSwipePreview(null)
      return
    }
    phoneSwipeTargetPanelIdRef.current = targetPanelId
    debugPhoneSwipe('preview_target_resolved', {
      preview,
      orderedIds: phoneTabOrderRef.current,
      resolved,
      targetPanelId,
      activePhonePanelId,
      externalPhoneActivePanelId,
      committedPhoneActivePanelId: phoneCommittedActivePanelId,
    })
    setPhoneSwipePreview({ ...preview, targetPanelId })
  }, [activePhonePanelId, externalPhoneActivePanelId, phoneCommittedActivePanelId, phoneSwipePreview, resolvePhoneSwipeTarget, workspacePanelsRef])

  useIOSSwipeGestures({
    enabled: isPhone,
    onBack: () => navigatePhoneStackOrder('back', phoneSwipeTargetPanelIdRef.current),
    onForward: () => navigatePhoneStackOrder('forward', phoneSwipeTargetPanelIdRef.current),
    onPreview: updatePhoneSwipePreview,
    onDiagnostic: (event, details) => debugPhoneSwipe(event, {
      ...details,
      activePhonePanelId,
      externalPhoneActivePanelId,
      committedPhoneActivePanelId: phoneCommittedActivePanelId,
      orderedIds: phoneTabOrderRef.current,
      previewTargetPanelId: phoneSwipeTargetPanelIdRef.current,
    }),
  })

  return {
    isPhone,
    activePhonePanelId,
    activePhoneSection,
    phoneNativeTitleRefreshKey,
    phoneTabOrderIds,
    phoneSwipePreview,
    suppressPhonePanelMotionForId,
  }
}

function phoneSectionForPanel(panel: WorkspacePanel | undefined): WorkspaceSection | undefined {
  if (!panel) return undefined
  if (panel.type === 'list') return panel.section
  if (panel.type === 'chat') return 'chats'
  if (isObjectWorkspacePanel(panel)) return objectListSectionForKind(panel.type)
  if (panel.type === 'utility') return panel.utility as WorkspaceSection
  return undefined
}
