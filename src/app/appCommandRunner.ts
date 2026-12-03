import { requestModelPicker } from './modelPickerRequests'
import type { FlushUnsavedDataOptions } from './vaultSwitchGuard'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { logRuntimeError } from '../services/logger'
import { errorMessageOr } from '../domain/errors'
import { AppAction, appActionForCommandId } from './appActions'
import { openObjectAction } from './actions/objectActions'
import { openChatAction } from './actions/chatActions'
import type { ActionRegistry } from './actions/actionRegistry'
import { runObjectAction } from './actions/objectActions'
import { runNavAction } from './makeRunAppAction'
import { closePanelsAction, runPanelAction } from './panelLifecycle'
import { runShellAction, shellCallbacks } from './actions/shellActions'
import type { PoutineAppCommand, PoutineAppCommandId } from '../platform/appCommandTypes'
import type { QuickEntryRequestInput } from './quickEntryQueue'
import { normalizeQuickEntryInput } from '../domain/quickEntryPlanning'
import { shareFailedNotice } from '../domain/appNotices'
import { publishAppNotice } from './appNoticeStore'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { createAndOpenVault } from './vaultCreation'
import { chooseVaultAction, openVaultPathAction, reindexVaultAction, type VaultSwitchResult } from './actions/vaultActions'
import type { BackgroundJob, WorkspacePanel } from './types'
import { runBackupVaultJob } from './backupVaultJob'
import { adjacentTabInFocusedGroup, numberedTabInFocusedGroup, otherTabsInFocusedGroup, tabNumberCommandIds, type WorkspaceTabCycleLayout } from './workspaceTabGroups'
import { handlePoutineNavigationUrl, type PoutineNavigationHandlerDeps } from './poutineNavigationHandler'
import { runChatAttachFiles } from './chatAttachCommand'
import { runPanelFindCommand } from './panelFindCommands'
import { runInsertLiveTable } from './noteLiveTableCommand'
import { openCardDraft, undoLastCardGrade } from './cardReviewActions'
import { requestLearnTab } from './learnTabIntent'
import { buildInfo } from './buildInfo'
import { windowComponentStates } from './windowComponentStates'
import { exportRuntimeDiagnosticLog } from '../services/runtimeDiagnostics'

export interface AppCommandRunnerContext {
  vaultPath: string
  activeWorkspaceTabIdRef: MutableRefObject<string>
  activeRightWorkspaceTabIdsRef: MutableRefObject<string[]>
  rightWorkspaceTabGroupsRef: MutableRefObject<string[][]>
  focusedWorkspacePanelIdRef: MutableRefObject<string>
  workspacePanelsRef: MutableRefObject<WorkspacePanel[]>
  /** The action runtime: navigation actions run as `nav.*` ids (docs/design/action-registry.md, unit 3). */
  navActions: ActionRegistry
  setCommandPaletteOpen: (open: boolean) => void
  /** Queues a Quick Entry request behind the open one (src/app/quickEntryQueue.ts): never replaces a draft. */
  enqueueQuickEntryRequest: (request: QuickEntryRequestInput) => void
  setRecoveryMessage: (message: string) => void
  /** The Jobs panel's list (a running backup is one entry, PF14). */
  publishJobs: (update: (jobs: BackgroundJob[]) => BackgroundJob[]) => void
  /** open.link: the same navigation actions the iOS deep-link listener uses (useIosNavigationLinks). */
  navigationLinks: PoutineNavigationHandlerDeps
  copyFocusedObjectId: () => void
  /** View ▸ Show/Hide Sidebar flips it. */
  setSidebarCollapsed: Dispatch<SetStateAction<boolean>>
  /** Back and forward in the focused tab (F12), and Cmd-Shift-T. */
  navigateTab: (direction: 'back' | 'forward') => void
  reopenClosedTab: () => void
  /** Flushes pending editor commits and saves dirty panels. No confirmation dialog. */
  flushUnsavedData: (reason: string, options?: FlushUnsavedDataOptions) => Promise<unknown> | void
}

export const appCommandRunnerHandledCommandIds = [
  'commandPalette.open',
  'quickEntry.open',
  'inbox.captureSelection',
  'file.chooseVault',
  'file.createVault',
  'file.openVaultPath',
  'file.revealVault',
  'file.backupVault',
  'file.exportDiagnostics',
  'file.openSettings',
  'file.newWindow',
  'file.restart',
  'file.save',
  'navigate.newTab',
  ...tabNumberCommandIds,
  'navigate.allTabs',
  'navigate.closeOtherTabs',
  'navigate.reopenClosedTab',
  'navigate.back',
  'navigate.forward',
  'navigate.nextTab',
  'navigate.previousTab',
  'navigate.moveTabNextGroup',
  'navigate.moveTabPreviousGroup',
  'navigate.closeTab',
  'object.raw',
  'object.id',
  'object.history',
  'object.pin',
  'object.undoDelete',
  'edit.undo',
  'edit.redo',
  'sync.reindex',
  'sync.restartOllama',
  'chat.chooseModel',
  'view.toggleSidebar',
  'find.open',
  'find.next',
  'find.previous',
  'find.useSelection',
  'notes.insertLiveTable',
  'edit.undoGrade',
  'learn.review',
  'learn.makeCard',
  'chat.attachFiles',
  'help.open',
  'browser.open',
  'search.vault',
  'open.chat',
  'open.object',
  'open.link',
  'share.failed',
] as const satisfies readonly PoutineAppCommandId[]

function quickEntryPayloadHasExplicitInput(payload: PoutineAppCommand) {
  return payload.text !== undefined || payload.imageDataUrl !== undefined || payload.url !== undefined || payload.html !== undefined
}

async function quickEntryTextFromClipboard(payload: PoutineAppCommand): Promise<{ text?: string; error?: string }> {
  if (quickEntryPayloadHasExplicitInput(payload)) return { text: payload.text }
  try {
    const text = await navigator.clipboard?.readText?.()
    return { text: text || undefined }
  } catch {
    return { error: 'Clipboard access was denied. Allow clipboard access, or paste into Quick Entry manually.' }
  }
}

/** A vault switch refused to keep edits it could not save (STORE-4) is told, not thrown. */
async function reportingRefusedSwitch(ctx: Pick<AppCommandRunnerContext, 'setRecoveryMessage'>, open: () => Promise<VaultSwitchResult>) {
  const { refusal } = await open()
  if (refusal) ctx.setRecoveryMessage(refusal)
}

/** The open tabs and groups, as the tab-group helpers read them. */
/** The chat of the focused panel (a chat panel's id is `chat:<id>`), or '' when focus is not in a chat. */
function focusedChatId(ctx: AppCommandRunnerContext): string {
  const id = ctx.focusedWorkspacePanelIdRef.current || ctx.activeWorkspaceTabIdRef.current || ''
  return id.startsWith('chat:') ? id.slice('chat:'.length) : ''
}

function tabLayout(ctx: AppCommandRunnerContext): WorkspaceTabCycleLayout {
  return {
    panelIds: ctx.workspacePanelsRef.current.map((panel) => panel.id),
    rightGroups: ctx.rightWorkspaceTabGroupsRef.current,
    activeLeftId: ctx.activeWorkspaceTabIdRef.current,
    activeRightIds: ctx.activeRightWorkspaceTabIdsRef.current,
    focusedId: ctx.focusedWorkspacePanelIdRef.current,
  }
}

/** The commands that open the command palette; every other command closes it. */
const paletteOpeningCommandIds: ReadonlySet<string> = new Set(['commandPalette.open', 'navigate.newTab'])

export function makeRunAppCommand(ctx: AppCommandRunnerContext) {
  return async function runAppCommand(command: PoutineAppCommandId | PoutineAppCommand) {
    const payload = typeof command === 'string' ? { id: command } : command
    // A command run from a key, the menu bar or a link means the user left the palette: an open
    // palette under the panel it opens kept its field focused, and its caret blinking, for good.
    if (!paletteOpeningCommandIds.has(payload.id)) ctx.setCommandPaletteOpen(false)
    const appAction = appActionForCommandId(payload.id)
    if (appAction) {
      await runNavAction(ctx.navActions, appAction)
      return
    }
    switch (payload.id) {
      case 'commandPalette.open':
        ctx.setCommandPaletteOpen(true)
        return
      case 'quickEntry.open': {
        const clipboard = await quickEntryTextFromClipboard(payload)
        if (clipboard.error) ctx.setRecoveryMessage(clipboard.error)
        const text = clipboard.text
        const source = payload.source ?? (text || payload.imageDataUrl ? 'mac-clipboard' : 'manual')
        const normalized = normalizeQuickEntryInput({
          text,
          html: payload.html,
          url: payload.url,
          imageDataUrl: payload.imageDataUrl,
          ...(payload.files?.length ? { files: payload.files } : {}),
          requestedKind: payload.suggestedKind,
          projectId: payload.projectId,
          source,
        })
        const hasInput = Boolean(normalized.text || normalized.imageDataUrl || normalized.files?.length)
        if (!hasInput && normalized.source === 'share') {
          ctx.setRecoveryMessage('Share payload was empty or unsupported. Share text, a URL, or an image to add it to Poutine.')
          // Nothing to save: the share is discarded, so main removes its file.
          // best-effort: an ack main never sees leaves the share in its queue for next launch.
          if (payload.shareId) void Promise.resolve(window.poutine?.acknowledgeShare?.(payload.shareId)).catch((error) => logRuntimeError('share.acknowledge_failed', error))
          return
        }
        if (!hasInput && normalized.source === 'smart-add') return
        const url = payload.url?.trim()
        // The dialog re-normalizes on edit. Without the url, text that already contains the link is guessed as a task.
        ctx.enqueueQuickEntryRequest({
          ...(payload.shareId ? { shareId: payload.shareId } : {}),
          text: normalized.text,
          imageDataUrl: normalized.imageDataUrl,
          ...(normalized.files ? { files: normalized.files } : {}),
          ...(normalized.projectId ? { projectId: normalized.projectId } : {}),
          ...(url ? { url } : {}),
          suggestedKind: normalized.suggestedKind,
          source: normalized.source,
        })
        return
      }
      case 'inbox.captureSelection':
        {
          await window.poutine?.captureSelectionToInbox?.().catch((error: unknown) => {
            ctx.setRecoveryMessage(errorMessageOr(error, 'Unable to capture the selection. Try again.'))
          })
        }
        return
      case 'file.chooseVault':
        await reportingRefusedSwitch(ctx, () => chooseVaultAction(ctx.navActions))
        return
      case 'file.createVault':
        await reportingRefusedSwitch(ctx, () => createAndOpenVault(payload.location ?? 'default', ctx))
        return
      case 'file.openVaultPath':
        if (payload.path) await reportingRefusedSwitch(ctx, () => openVaultPathAction(ctx.navActions, payload.path ?? ''))
        return
      case 'file.revealVault':
        if (ctx.vaultPath !== noVaultSelectedLabel) {
          await window.poutine?.revealVault?.(ctx.vaultPath).catch((error: unknown) => {
            ctx.setRecoveryMessage(errorMessageOr(error, 'Unable to reveal vault.'))
          })
        }
        return
      case 'file.backupVault':
        if (ctx.vaultPath !== noVaultSelectedLabel) {
          if (!window.poutine?.backupVault) {
            ctx.setRecoveryMessage('Back Up Vault is not available in this app build.')
            return
          }
          // SJ minor: success is main's "Vault backup saved" notification (with Show in Folder), not a recovery message;
          // a cancel says nothing.
          await runBackupVaultJob({ vaultPath: ctx.vaultPath, api: { backupVault: window.poutine.backupVault, onBackupVaultProgress: window.poutine.onBackupVaultProgress }, publishJobs: ctx.publishJobs })
            .catch((error: unknown) => { ctx.setRecoveryMessage(errorMessageOr(error, 'Unable to back up the vault.')) })
        }
        return
      case 'file.exportDiagnostics':
        if (ctx.vaultPath !== noVaultSelectedLabel) {
          if (window.poutine?.exportDiagnosticBundle) {
            try {
              const result = await window.poutine.exportDiagnosticBundle(ctx.vaultPath, windowComponentStates(ctx.vaultPath))
              if (result.ok) ctx.setRecoveryMessage(`Diagnostic bundle saved to ${result.path}.`)
            } catch (error) {
              ctx.setRecoveryMessage(errorMessageOr(error, 'Unable to export diagnostics.'))
            }
            return
          }
          try {
            const result = await exportRuntimeDiagnosticLog(ctx.vaultPath, buildInfo.appVersion)
            if (result.ok) ctx.setRecoveryMessage('Diagnostics shared.')
            else if (result.reason !== 'cancelled') ctx.setRecoveryMessage(result.reason)
          } catch (error) {
            ctx.setRecoveryMessage(errorMessageOr(error, 'Unable to export diagnostics.'))
          }
        }
        return
      case 'file.openSettings':
        shellCallbacks(ctx.navActions).openUtilityPanel('settings')
        return
      case 'file.newWindow': {
        if (!window.poutine?.newWindow) {
          ctx.setRecoveryMessage('New Window is not available in this app build.')
          return
        }
        const result = await window.poutine.newWindow()
        if (!result?.ok) ctx.setRecoveryMessage('Unable to open a new window.')
        return
      }
      case 'file.restart': {
        if (!window.poutine?.reopenApp) {
          ctx.setRecoveryMessage('Restart is not available in this app build.')
          return
        }
        const result = await window.poutine.reopenApp()
        if (!result?.ok) ctx.setRecoveryMessage('Unable to restart Poutine.')
        return
      }
      case 'file.save':
        await ctx.flushUnsavedData('save', { showFieldErrors: true })
        return
      case 'navigate.closeTab': {
        const id = ctx.focusedWorkspacePanelIdRef.current || ctx.activeWorkspaceTabIdRef.current
        if (!id || !ctx.workspacePanelsRef.current.some((panel) => panel.id === id)) return
        closePanelsAction(ctx.navActions, [id])
        return
      }
      case 'navigate.reopenClosedTab':
        ctx.reopenClosedTab()
        return
      case 'navigate.back':
      case 'navigate.forward':
        ctx.navigateTab(payload.id === 'navigate.back' ? 'back' : 'forward')
        return
      case 'navigate.nextTab':
      case 'navigate.previousTab': {
        const next = adjacentTabInFocusedGroup(tabLayout(ctx), payload.id === 'navigate.nextTab' ? 'next' : 'previous')
        if (next) runPanelAction(ctx.navActions, 'panel.focus', next)
        return
      }
      case 'navigate.moveTabNextGroup':
      case 'navigate.moveTabPreviousGroup':
        runShellAction(ctx.navActions, 'shell.move-focused-tab', { direction: payload.id === 'navigate.moveTabNextGroup' ? 'next' : 'previous' })
        return
      case 'navigate.tab1':
      case 'navigate.tab2':
      case 'navigate.tab3':
      case 'navigate.tab4':
      case 'navigate.tab5':
      case 'navigate.tab6':
      case 'navigate.tab7':
      case 'navigate.tab8':
      case 'navigate.lastTab': {
        const target = numberedTabInFocusedGroup(tabLayout(ctx), payload.id === 'navigate.lastTab' ? 'last' : tabNumberCommandIds.indexOf(payload.id) + 1)
        if (target) runPanelAction(ctx.navActions, 'panel.focus', target)
        return
      }
      case 'navigate.newTab':
        ctx.setCommandPaletteOpen(true)
        return
      case 'navigate.allTabs':
        shellCallbacks(ctx.navActions).openUtilityPanel('tabs')
        return
      case 'navigate.closeOtherTabs': {
        const others = otherTabsInFocusedGroup(tabLayout(ctx))
        if (others.length) closePanelsAction(ctx.navActions, others)
        return
      }
      case 'object.raw':
        runShellAction(ctx.navActions, 'shell.open-focused-raw')
        return
      case 'object.id':
        ctx.copyFocusedObjectId()
        return
      case 'object.history':
        runShellAction(ctx.navActions, 'shell.open-focused-history')
        return
      case 'object.pin':
        runShellAction(ctx.navActions, 'shell.toggle-focused-pinned')
        return
      case 'object.undoDelete':
      case 'edit.undo':
        await runObjectAction(ctx.navActions, 'object.undo-delete', { kind: 'none' })
        return
      case 'edit.redo':
        return
      case 'sync.reindex':
        await reindexVaultAction(ctx.navActions)
        return
      case 'chat.chooseModel':
        if (!requestModelPicker(payload.chatId ?? focusedChatId(ctx))) ctx.setRecoveryMessage('Open a chat to choose its model.')
        return
      case 'sync.restartOllama': {
        try {
          const result = await window.poutine?.restartOllama?.()
          ctx.setRecoveryMessage(result?.ok ? 'Ollama restart requested.' : result ? 'Automatic Ollama restart is not available on this device.' : 'Unable to restart Ollama.')
        } catch (error) {
          ctx.setRecoveryMessage(errorMessageOr(error, 'Unable to restart Ollama.'))
        }
        return
      }
      case 'view.toggleSidebar':
        ctx.setSidebarCollapsed((collapsed) => !collapsed)
        return
      case 'find.open':
      case 'find.next':
      case 'find.previous':
      case 'find.useSelection':
        runPanelFindCommand(payload.id, payload.browserPanelId)
        return
      case 'notes.insertLiveTable':
        if (!runInsertLiveTable()) ctx.setRecoveryMessage('Open a note to insert a live table.')
        return
      case 'edit.undoGrade':
        await undoLastCardGrade()
        return
      case 'learn.review':
        requestLearnTab('review')
        shellCallbacks(ctx.navActions).openUtilityPanel('learn')
        return
      case 'learn.makeCard': {
        const text = typeof window === 'undefined' ? '' : window.getSelection()?.toString().trim() ?? ''
        if (!text) return
        const panel = ctx.workspacePanelsRef.current.find((item) => item.id === ctx.focusedWorkspacePanelIdRef.current)
        const sourceId = panel && 'noteId' in panel ? panel.noteId : undefined
        openCardDraft({ front: text, sourceId, sourceAnchor: text }, 'new-group')
        return
      }
      case 'chat.attachFiles':
        if (!runChatAttachFiles()) ctx.setRecoveryMessage('Open a chat to attach files.')
        return
      case 'help.open':
        shellCallbacks(ctx.navActions).openUtilityPanel('docs', 'new-group')
        return
      case 'browser.open':
        // A link opened from a context menu goes to a new group (the default placement rule).
        if (payload.url) await runNavAction(ctx.navActions, AppAction.openBrowser(payload.url, 'new-group'))
        return
      case 'search.vault':
        if (payload.text) runShellAction(ctx.navActions, 'shell.open-vault-search', { text: payload.text })
        return
      case 'open.chat':
        if (payload.objectId) openChatAction(ctx.navActions, payload.objectId)
        return
      case 'open.object':
        if (payload.objectId) openObjectAction(ctx.navActions, payload.objectId)
        return
      case 'open.link':
        if (payload.url) handlePoutineNavigationUrl(payload.url, ctx.navigationLinks)
        return
      case 'share.failed':
        // The notice tray (X6): one notice per share, dismissible, never a transient banner.
        if (payload.text) publishAppNotice(shareFailedNotice(payload.shareId ?? payload.text, payload.text))
        return
      default:
        return
    }
  }
}
