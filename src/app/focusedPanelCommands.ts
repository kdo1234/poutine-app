import { noVaultSelectedLabel } from '../domain/vaultSelection'
import type { ObjectKind } from '../domain/types'
import { chatFilePath } from '../services/chatVault'
import { rawObjectTargetForPanel, rawPanelActionForPanel, type RawObjectTarget, type RawPanelActionDeps } from './rawObjectTarget'
import type { WorkspacePanel } from './types'
import { trimTrailingSlashes } from '../domain/trailingTrim'

export interface FocusedPanelCommandsDeps extends RawPanelActionDeps {
  /** The focused panel (or the active left tab when nothing is focused). */
  focusedPanel: () => WorkspacePanel | undefined
  vaultPath: string
  copyText: (text: string) => unknown
  setRecoveryMessage: (message: string) => void
  openFileHistoryPanel: (relativePath: string) => unknown
  openObjectHistoryPanel: (kind: ObjectKind, id: string, title: string, filePath: string) => unknown
  objectPinAction: (kind: ObjectKind, id: string) => { onToggle: () => void }
}

/**
 * The app commands that act on the focused tab's object (open raw, copy id, history,
 * pin), for every object kind through `rawObjectTargetForPanel` (KIND-2).
 */
export function makeFocusedPanelCommands(deps: FocusedPanelCommandsDeps) {
  /** The focused panel's saved object, or null (a not-yet-saved person or project has no id). */
  function focusedObjectTarget(panel = deps.focusedPanel()): RawObjectTarget | null {
    const target = panel ? rawObjectTargetForPanel(panel, deps) : null
    return target?.id ? target : null
  }

  function openFocusedRawPanel() {
    const panel = deps.focusedPanel()
    const action = panel ? rawPanelActionForPanel(panel, deps) : null
    if (action) action.onClick()
    else deps.setRecoveryMessage('No raw file is available for the focused tab.')
  }

  function copyFocusedObjectId() {
    const panel = deps.focusedPanel()
    if (panel?.type === 'chat' && panel.chatId) {
      void deps.copyText(panel.chatId)
      return
    }
    const target = focusedObjectTarget(panel)
    if (target) void deps.copyText(target.id)
    else deps.setRecoveryMessage('No ID is available for the focused tab.')
  }

  function openFocusedObjectHistory() {
    const panel = deps.focusedPanel()
    if (panel?.type === 'chat' && deps.vaultPath !== noVaultSelectedLabel) {
      const absolutePath = chatFilePath(deps.vaultPath, panel.chatId)
      const relativePath = absolutePath.replace(`${trimTrailingSlashes(deps.vaultPath)}/`, '')
      void deps.openFileHistoryPanel(relativePath)
      return
    }
    const target = focusedObjectTarget(panel)
    if (target) void deps.openObjectHistoryPanel(target.kind, target.id, target.title, target.filePath)
    else deps.setRecoveryMessage('No object history is available for the focused tab.')
  }

  function toggleFocusedObjectPinned() {
    const target = focusedObjectTarget()
    if (!target) {
      deps.setRecoveryMessage('No pinnable object is focused.')
      return
    }
    deps.objectPinAction(target.kind, target.id).onToggle()
  }

  return { openFocusedRawPanel, copyFocusedObjectId, openFocusedObjectHistory, toggleFocusedObjectPinned }
}
