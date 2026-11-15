import type { MouseEvent } from 'react'
import type { PoutineAppCommand, PoutineAppCommandId } from '../../platform/appCommandTypes'
import type { BrowserExtensionBrowser } from '../../platform/hostIntegrationTypes'
import type { ObjectKind, ProjectRecord, TaskRecord, TranscriptRecord } from '../../domain/types'
import type { DeleteSetMember } from '../deleteOperationRunner'
import type { DeleteOutcome, RemoveTarget } from '../objectRemove'
import type { NavigablePanel } from '../tabNavigationHistory'
import type { PersonPanelSaveRequest } from '../orchestrators/personOrchestrators'
import type { OpenInVaultRequest } from '../vaultRowScope'
import type { PeopleFieldTarget } from '../../components/panelComposition'
import type { SidebarNewActionId } from '../sidebarRegistry'
import type { BackgroundJob, DockListItem, ObjectContextMenuOpenOptions, ObjectContextMenuTarget, ObjectLinkTarget, ObjectMenuOpenEvent, OpenFocusOptions, TaskEvalViewerTab, UtilityPanelType, WorkspaceOpenMode, WorkspaceSection } from '../types'
import type { InlineNoteCreateOptions, InlineNoteScope } from '../../domain/inlineNoteScope'
import type { InlineTaskCreateOptions, InlineTaskScope } from '../../domain/inlineTaskScope'
import type { AppAction as AppActionModel } from '../appActions'
import { runNavAction } from '../makeRunAppAction'
import { type ActionRegistry, type ActionTarget } from './actionRegistry'

/** What each shell action is given. The shell's chrome (sidebar, overlays, panels) runs these ids instead of receiving the function as a prop (APP-1). */
export interface ShellActionArgs {
  'shell.toggle-window-pinned': undefined
  'shell.toggle-app-mode': undefined
  'shell.run-command': { command: PoutineAppCommandId | PoutineAppCommand }
  'shell.open-sidebar-list-tab-menu': { event: MouseEvent<HTMLElement>; section: WorkspaceSection }
  'shell.open-sidebar-tab-menu': { event: MouseEvent<HTMLElement>; label: string; onOpen: (mode: WorkspaceOpenMode) => void }
  'shell.open-close-tabs-menu': { event: MouseEvent<HTMLElement> }
  'shell.sidebar-new': { actionId: SidebarNewActionId; mode?: WorkspaceOpenMode }
  'shell.open-browser-extension-installer': { browser: BrowserExtensionBrowser }
  'shell.open-mac-share-installer': undefined
  'shell.open-browser-extension-target': { browser: BrowserExtensionBrowser }
  'shell.open-mac-share-target': undefined
  'object.open-kind-panel': { kind: ObjectKind; id: string; mode?: WorkspaceOpenMode }
  'object.open-link-menu': { event: ObjectMenuOpenEvent; target: ObjectLinkTarget; open: (mode: WorkspaceOpenMode) => void }
  'object.open-raw-text': { title: string; ownerId: string; filePath: string }
  'object.open-report-compare': { leftReportId: string; rightReportId: string }
  'object.add-person-to-field': { target: PeopleFieldTarget; memberId: string }
  'object.remove-person-from-field': { target: PeopleFieldTarget; memberId: string }
  'chat.open-menu': { event: MouseEvent<HTMLButtonElement>; kind: ObjectKind | 'chat' | 'day'; id: string; title: string }
  'chat.open-menu-at': { kind: ObjectKind | 'chat' | 'day'; id: string; title: string; x: number; y: number; contextText?: string; ownerPanelId?: string }
  'chat.open-raw': { remoteId: string; title: string }
  'object.open-context-menu-for-targets': { event: MouseEvent; item: DockListItem; targets: ObjectContextMenuTarget[]; options?: ObjectContextMenuOpenOptions }
  'object.open-context-menu': { event: MouseEvent; item: DockListItem; options?: ObjectContextMenuOpenOptions }
  'object.create-inline-task': { name: string; scope: InlineTaskScope; options?: InlineTaskCreateOptions }
  'object.create-inline-note': { body: string; scope: InlineNoteScope; options?: InlineNoteCreateOptions }
  'object.open-raw-json': { title: string; path: string; value: unknown }
  'object.open-raw-file': { title: string; path: string }
  'object.open-editable-raw-file': { title: string; path: string }
  'object.save-raw-file': { filePath: string; text: string; expectedText: string }
  'shell.open-background-job': { job: BackgroundJob }
  'shell.reset-view-state': undefined
  'settings.cancel-mlx-download': { modelId: string }
  'settings.delete-mlx-model': { modelId: string }
  'nav.open-list-instance': { section: WorkspaceSection; mode?: WorkspaceOpenMode }
  'shell.move-focused-tab': { direction: 'next' | 'previous' }
  'shell.open-focused-raw': undefined
  'shell.open-focused-history': undefined
  'shell.toggle-focused-pinned': undefined
  'shell.open-vault-search': { text: string }
  'delete.run-set': { title: string; set: readonly DeleteSetMember[]; options?: { agentRunId?: string } }
  'delete.open-linker': { kind: string; id: string }
  'vault.open-in-vault': { vaultId: string; request: OpenInVaultRequest }
  'project.toggle-tree-collapsed': { id: string }
  'shell.save-all-dirty': undefined
  'object.open-panel': { panel: NavigablePanel; mode?: WorkspaceOpenMode; navigation?: 'push' | 'history'; focusOptions?: OpenFocusOptions }
  'object.remove': { targets: readonly RemoveTarget[]; label: string; options?: { confirm?: boolean } }
  'object.open-task-draft': { task: TaskRecord; options?: { focus?: boolean; mode?: WorkspaceOpenMode } & OpenFocusOptions }
  'object.open-transcript-draft': { record: TranscriptRecord; options?: { focus?: boolean; mode?: WorkspaceOpenMode } & OpenFocusOptions }
  'task.create-workspace': { task: TaskRecord; options?: { focus?: boolean; notShownHere?: boolean } & OpenFocusOptions }
  'person.rename': { request: PersonPanelSaveRequest }
  'project.save': { record: ProjectRecord }
}

export type ShellActionId = keyof ShellActionArgs

/** One handler per id; a returned value reaches the caller as the outcome's value. */
export type ShellActionHandlers = { [K in ShellActionId]: (args: ShellActionArgs[K]) => unknown }

const noTarget: ActionTarget = { kind: 'none' }

/** Registers the one owner of every shell action id (UI-2). */
export function registerShellActions(actions: ActionRegistry, handlers: ShellActionHandlers): void {
  for (const id of Object.keys(handlers) as ShellActionId[]) {
    const handler = handlers[id] as (args: unknown) => unknown
    actions.register(id, async (_target, args) => ({ value: await handler(args) }))
  }
}

/** Runs a shell action id (no target; the focused-tab ids act on the tab the shell says is focused when the user's command arrives). A failure notifies once (UI-4). */
export function runShellAction<K extends ShellActionId>(actions: ActionRegistry, id: K, args?: ShellActionArgs[K]): void {
  void actions.run(id, noTarget, args)
}
const fire = runShellAction

/** Runs a shell action id and returns its value; `fallback` when it did not run (a failure notified once, UI-4). */
async function shellActionValue<K extends ShellActionId, T>(actions: ActionRegistry, id: K, args: ShellActionArgs[K], fallback: T): Promise<T> {
  const outcome = await actions.run(id, noTarget, args)
  return outcome.status === 'ran' ? outcome.value as T : fallback
}

/** Runs the delete set through `delete.run-set`; false when it did not complete or failed (the failure notified once, UI-4). */
async function runDeleteSetAction(actions: ActionRegistry, args: ShellActionArgs['delete.run-set']): Promise<boolean> {
  const outcome = await actions.run('delete.run-set', noTarget, args)
  return outcome.status === 'ran' && outcome.value === true
}

/** The callbacks the chrome hands to its children (sidebar, overlays, phone shell, panel contexts): each runs one registry id. */
export function shellCallbacks(actions: ActionRegistry) {
  return {
    toggleWindowPinned: () => fire(actions, 'shell.toggle-window-pinned'),
    toggleAppMode: () => fire(actions, 'shell.toggle-app-mode'),
    runAppCommand: async (command: PoutineAppCommandId | PoutineAppCommand) => { await actions.run('shell.run-command', noTarget, { command }) },
    openWorkspaceSection: (section: WorkspaceSection, mode?: WorkspaceOpenMode) => { void runNavAction(actions, { type: 'open-list', section, mode }) },
    openWorkspaceSectionInstance: (section: WorkspaceSection, mode?: WorkspaceOpenMode) => fire(actions, 'nav.open-list-instance', { section, mode }),
    openObjectChatMenu: (event: MouseEvent<HTMLButtonElement>, kind: ObjectKind | 'chat' | 'day', id: string, title: string) => fire(actions, 'chat.open-menu', { event, kind, id, title }),
    openObjectChatMenuAt: (kind: ObjectKind | 'chat' | 'day', id: string, title: string, x: number, y: number, contextText?: string, ownerPanelId?: string) => fire(actions, 'chat.open-menu-at', { kind, id, title, x, y, contextText, ownerPanelId }),
    openRawChatPanel: (remoteId: string, title: string) => fire(actions, 'chat.open-raw', { remoteId, title }),
    openObjectContextMenuForTargets: (event: MouseEvent, item: DockListItem, targets: ObjectContextMenuTarget[], options?: ObjectContextMenuOpenOptions) => fire(actions, 'object.open-context-menu-for-targets', { event, item, targets, options }),
    openObjectContextMenu: (event: MouseEvent, item: DockListItem, options?: ObjectContextMenuOpenOptions) => fire(actions, 'object.open-context-menu', { event, item, options }),
    createInlineTask: async (name: string, scope: InlineTaskScope, options?: InlineTaskCreateOptions) => { await actions.run('object.create-inline-task', noTarget, { name, scope, options }) },
    createInlineNote: async (body: string, scope: InlineNoteScope, options?: InlineNoteCreateOptions) => { await actions.run('object.create-inline-note', noTarget, { body, scope, options }) },
    openRawJsonPanel: async (title: string, path: string, value: unknown) => { await actions.run('object.open-raw-json', noTarget, { title, path, value }) },
    openRawFilePanel: async (title: string, path: string) => { await actions.run('object.open-raw-file', noTarget, { title, path }) },
    openEditableRawFilePanel: async (title: string, path: string) => { await actions.run('object.open-editable-raw-file', noTarget, { title, path }) },
    saveRawFile: async (filePath: string, text: string, expectedText: string) => { await actions.run('object.save-raw-file', noTarget, { filePath, text, expectedText }) },
    openBackgroundJobTab: (job: BackgroundJob) => fire(actions, 'shell.open-background-job', { job }),
    resetViewState: () => fire(actions, 'shell.reset-view-state'),
    cancelMlxDownload: (modelId: string) => fire(actions, 'settings.cancel-mlx-download', { modelId }),
    deleteMlxModel: (modelId: string) => fire(actions, 'settings.delete-mlx-model', { modelId }),
    runAppAction: (action: AppActionModel) => runNavAction(actions, action),
    openUtilityPanel: (utility: UtilityPanelType, mode?: WorkspaceOpenMode) => { void runNavAction(actions, { type: 'open-utility', utility, mode }) },
    openEvalPanel: (evalTab: TaskEvalViewerTab, _filePath?: string, mode?: WorkspaceOpenMode) => { void runNavAction(actions, { type: 'open-eval', evalTab, mode }) },
    openSidebarListTabMenu: (event: MouseEvent<HTMLElement>, section: WorkspaceSection) => fire(actions, 'shell.open-sidebar-list-tab-menu', { event, section }),
    openSidebarTabMenu: (event: MouseEvent<HTMLElement>, label: string, onOpen: (mode: WorkspaceOpenMode) => void) => fire(actions, 'shell.open-sidebar-tab-menu', { event, label, onOpen }),
    openCloseTabsMenu: (event: MouseEvent<HTMLElement>) => fire(actions, 'shell.open-close-tabs-menu', { event }),
    runSidebarNewAction: (actionId: SidebarNewActionId, mode?: WorkspaceOpenMode) => fire(actions, 'shell.sidebar-new', { actionId, mode }),
    openBrowserExtensionInstaller: (browser: BrowserExtensionBrowser) => fire(actions, 'shell.open-browser-extension-installer', { browser }),
    openMacShareExtensionInstaller: () => fire(actions, 'shell.open-mac-share-installer'),
    openBrowserExtensionTarget: (browser: BrowserExtensionBrowser) => fire(actions, 'shell.open-browser-extension-target', { browser }),
    openMacShareExtensionTarget: () => fire(actions, 'shell.open-mac-share-target'),
    openObjectKindPanel: (kind: ObjectKind, id: string, mode?: WorkspaceOpenMode) => fire(actions, 'object.open-kind-panel', { kind, id, mode }),
    openObjectLinkMenu: (event: ObjectMenuOpenEvent, target: ObjectLinkTarget, open: (mode: WorkspaceOpenMode) => void) => fire(actions, 'object.open-link-menu', { event, target, open }),
    openRawObjectText: (title: string, sourceId: string, filePath: string) => fire(actions, 'object.open-raw-text', { title, ownerId: sourceId, filePath }),
    openReportComparePanel: (leftReportId: string, rightReportId: string) => fire(actions, 'object.open-report-compare', { leftReportId, rightReportId }),
    addPeopleToField: (target: PeopleFieldTarget, personId: string) => fire(actions, 'object.add-person-to-field', { target, memberId: personId }),
    removePersonFromField: (target: PeopleFieldTarget, personId: string) => fire(actions, 'object.remove-person-from-field', { target, memberId: personId }),
    runDeleteSet: (title: string, set: readonly DeleteSetMember[], options?: { agentRunId?: string }) => runDeleteSetAction(actions, { title, set, options }),
    openInVault: (vaultId: string, request: OpenInVaultRequest) => fire(actions, 'vault.open-in-vault', { vaultId, request }),
    toggleProjectTreeCollapsed: (id: string) => fire(actions, 'project.toggle-tree-collapsed', { id }),
    saveAllDirty: async () => { await actions.run('shell.save-all-dirty', noTarget) },
    openObjectPanel: (panel: NavigablePanel, mode?: WorkspaceOpenMode, navigation?: 'push' | 'history', focusOptions?: OpenFocusOptions) => fire(actions, 'object.open-panel', { panel, mode, navigation, focusOptions }),
    removeObjects: (targets: readonly RemoveTarget[], label: string, options?: { confirm?: boolean }) => shellActionValue<'object.remove', DeleteOutcome>(actions, 'object.remove', { targets, label, options }, 'cancelled'),
    openTaskDraft: (task: TaskRecord, options?: { focus?: boolean; mode?: WorkspaceOpenMode } & OpenFocusOptions) => fire(actions, 'object.open-task-draft', { task, options }),
    openTranscriptDraft: (record: TranscriptRecord, options?: { focus?: boolean; mode?: WorkspaceOpenMode } & OpenFocusOptions) => fire(actions, 'object.open-transcript-draft', { record, options }),
    createWorkspaceTask: async (task: TaskRecord, options?: { focus?: boolean; notShownHere?: boolean } & OpenFocusOptions) => { await actions.run('task.create-workspace', noTarget, { task, options }) },
    renamePerson: (request: PersonPanelSaveRequest) => shellActionValue<'person.rename', string | false>(actions, 'person.rename', { request }, false),
    saveProjectRecord: (record: ProjectRecord) => shellActionValue<'project.save', boolean>(actions, 'project.save', { record }, false),
    openDeleteLinker: (kind: string, id: string) => fire(actions, 'delete.open-linker', { kind, id }),
  }
}

type ShellCallbacks = ReturnType<typeof shellCallbacks>

/** `shellCallbacks` over a registry that is only known after the first render (the ref a composition fills in): each call builds the callbacks then, so an early hook input can hold one and run the id later. */
export function lateShellCallbacks(ref: { readonly current: ActionRegistry | undefined }): ShellCallbacks {
  return new Proxy({} as ShellCallbacks, {
    get: (_target, name) => {
      if (typeof name !== 'string') return undefined
      return (...args: unknown[]) => {
        if (!ref.current) throw new Error('The action registry is not ready yet')
        return (shellCallbacks(ref.current) as unknown as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args)
      }
    },
  })
}
