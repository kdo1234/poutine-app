import type { Dispatch, SetStateAction } from 'react'
import { nextChatId } from '../services/chatVault'
import { platformMethod } from '../platform/platformApi'
import { isPoutineId, randomIdText } from '../domain/ids'
import type { ObjectKind } from '../domain/types'
import { kindPanelOpeners } from './kindPanelOpeners'
import type {
  TaskEvalViewerTab,
  UtilityPanelType,
  WorkspaceOpenMode,
  WorkspacePanel,
  WorkspaceSection,
} from './types'
import type { useTaskEval } from '../eval/useTaskEval'
import { evalPanelId } from '../eval/taskEvalPanelIds'
import { primaryListPanelId } from './listPanelInstances'
import { consumeNoteOpenLine } from './noteLineHighlight'
import { nowMs } from '../domain/dateKeys'

interface Deps {
  /** The window's mounted vault — every panel opened here is scoped to it (Phase 8 D2). */
  sessionVaultId: string
  workspacePanels: WorkspacePanel[]
  workspacePanelsRef: { current: WorkspacePanel[] }
  setActiveWorkspaceSection: Dispatch<SetStateAction<WorkspaceSection>>
  setWorkspacePanels: Dispatch<SetStateAction<WorkspacePanel[]>>
  setChatMessageScrollTargets: Dispatch<SetStateAction<Record<string, string>>>
  arrangeWorkspacePanelTab: (id: string, mode: WorkspaceOpenMode) => void
  openObjectPanel: (panel: Exclude<WorkspacePanel, { type: 'list' }>, mode?: WorkspaceOpenMode) => void
  setSelectedObjectId: (kind: ObjectKind, id: string) => void
  taskEval: ReturnType<typeof useTaskEval>
}

/** Wave 11 extraction: small panel-open helpers, derived from AppShell. */
export function makePanelOpeners(deps: Deps) {
  const {
    sessionVaultId, workspacePanels, workspacePanelsRef,
    setActiveWorkspaceSection, setWorkspacePanels, setChatMessageScrollTargets,
    arrangeWorkspacePanelTab, openObjectPanel, setSelectedObjectId, taskEval,
  } = deps

  function openWorkspaceSection(section: WorkspaceSection, mode: WorkspaceOpenMode = 'new-group') {
    setActiveWorkspaceSection(section)
    const id = primaryListPanelId(section)
    arrangeWorkspacePanelTab(id, mode)
    setWorkspacePanels((current) => (
      current.some((panel) => panel.id === id) ? current : [...current, { id, vaultId: sessionVaultId, type: 'list', section }]
    ))
  }

  function nextWorkspaceSectionInstanceId(section: WorkspaceSection, panels = workspacePanelsRef.current) {
    // An instance beyond the primary keys its own search, filters and selection (APP-2).
    const baseId = primaryListPanelId(section)
    const used = new Set(panels
      .filter((panel) => panel.type === 'list' && panel.section === section)
      .map((panel) => panel.id))
    if (!used.has(baseId)) return baseId
    for (let index = 2; ; index += 1) {
      const id = `${baseId}:${index}`
      if (!used.has(id)) return id
    }
  }

  function openWorkspaceSectionInstance(section: WorkspaceSection, mode: WorkspaceOpenMode = 'new-group') {
    setActiveWorkspaceSection(section)
    const id = nextWorkspaceSectionInstanceId(section)
    arrangeWorkspacePanelTab(id, mode)
    setWorkspacePanels((current) => current.some((panel) => panel.id === id) ? current : [...current, { id, vaultId: sessionVaultId, type: 'list', section }])
  }

  function openUtilityPanel(utility: UtilityPanelType, mode: WorkspaceOpenMode = 'new-group') {
    const id = `utility:${utility}`
    arrangeWorkspacePanelTab(id, mode)
    setWorkspacePanels((current) => current.some((panel) => panel.id === id) ? current : [...current, { id, vaultId: sessionVaultId, type: 'utility', utility }])
  }

  /** Two runs of a routine side by side, in a tab group of their own (B16). */
  function openReportComparePanel(leftReportId: string, rightReportId: string) {
    openObjectPanel({ id: `report-compare:${leftReportId}:${rightReportId}`, vaultId: sessionVaultId, type: 'report-compare', leftReportId, rightReportId }, 'new-group')
  }

  function openWelcomePanel() {
    const id = 'welcome'
    arrangeWorkspacePanelTab(id, 'same-group')
    setWorkspacePanels((current) => current.some((panel) => panel.id === id) ? current : [...current, { id, vaultId: sessionVaultId, type: 'welcome' }])
  }

  function openEvalPanel(evalTab: TaskEvalViewerTab, filePath?: string, mode: WorkspaceOpenMode = 'new-group') {
    if (!filePath) taskEval.resetEvalTabState(evalTab)
    const id = evalPanelId(evalTab, filePath)
    arrangeWorkspacePanelTab(id, mode)
    setWorkspacePanels((current) => current.some((panel) => panel.id === id)
      ? current
      : [...current, { id, vaultId: sessionVaultId, type: 'eval', evalTab, filePath }])
    if (filePath) taskEval.syncTaskEvalStatusFromJob(evalTab, filePath)
  }

  function evalPanelFilePath(panelId?: string) {
    if (!panelId) return ''
    const panel = workspacePanels.find((item) => item.id === panelId)
    return panel?.type === 'eval' ? panel.filePath ?? '' : ''
  }

  function openObjectKindPanel(kind: ObjectKind, id: string, mode?: WorkspaceOpenMode) {
    if (!id) return
    setSelectedObjectId(kind, id)
    const highlightLine = consumeNoteOpenLine(id)
    const panelId = `${kind}:${id}`
    const panel = {
      id: panelId,
      vaultId: sessionVaultId,
      type: kind,
      [`${kind}Id`]: id,
      ...(highlightLine === undefined ? {} : { highlightLine }),
    } as Exclude<WorkspacePanel, { type: 'list' }>
    // An already-open panel is reused. openObjectPanel copies or clears the line on that object.
    openObjectPanel(panel, mode)
  }


  function openChatPanelInNewGroup(chatId?: string, mode?: WorkspaceOpenMode) {
    const safeChatId = chatId && isPoutineId(chatId, 'chat') ? chatId : nextChatId()
    const id = `chat:${safeChatId}`
    openObjectPanel({ id, vaultId: sessionVaultId, type: 'chat', chatId: safeChatId }, mode)
  }

  function openChatPanelAtMessage(chatId: string, messageId: string) {
    setChatMessageScrollTargets((current) => ({ ...current, [chatId]: messageId }))
    openChatPanelInNewGroup(chatId)
  }

  function openDatePanel(date: string) {
    openObjectPanel({ id: `date:${date}`, vaultId: sessionVaultId, type: 'date', date })
  }

  /**
   * Opens (or reuses) the in-app browser panel. An existing browser panel is
   * focused and, when a url is given, navigated in place (the main-process
   * view survives tab switches); otherwise a new browser panel is created.
   */
  function openBrowserPanel(url?: string, mode: WorkspaceOpenMode = 'new-group') {
    const existing = workspacePanelsRef.current.find((panel) => panel.type === 'browser')
    if (existing) {
      arrangeWorkspacePanelTab(existing.id, mode)
      if (url) {
        setWorkspacePanels((current) => current.map((panel) =>
          panel.id === existing.id && panel.type === 'browser' ? { ...panel, url } : panel))
        void platformMethod('browserNavigate')?.(existing.id, url)
      }
      return
    }
    const id = `browser:${nowMs().toString(36)}${randomIdText(4)}`
    openObjectPanel({ id, vaultId: sessionVaultId, type: 'browser', ...(url ? { url } : {}) }, mode)
  }

  return {
    openWorkspaceSection, openWorkspaceSectionInstance,
    openUtilityPanel, openReportComparePanel, openWelcomePanel, openEvalPanel, evalPanelFilePath,
    openObjectKindPanel,
    ...kindPanelOpeners(openObjectKindPanel),
    openChatPanelInNewGroup, openChatPanelAtMessage, openDatePanel, openBrowserPanel,
  }
}
