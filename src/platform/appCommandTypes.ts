/** App command ids and the command payload the host (Electron menu, notifications, Share extension, Quick Entry) sends the renderer. Split out of the former macIntegration.ts. */

import type { NewObjectActionId } from '../domain/objectKindConfig'
import type { InboxImportFile } from '../domain/inboxImport'
import type { QuickEntrySource } from '../domain/quickEntryPlanning'

export type PoutineAppCommandId =
  | 'commandPalette.open'
  | 'quickEntry.open'
  | 'inbox.captureSelection'
  | 'file.chooseVault'
  | 'file.createVault'
  | 'file.revealVault'
  | 'file.backupVault'
  | 'file.exportDiagnostics'
  | 'file.openSettings'
  | 'file.openVaultPath'
  | 'file.newWindow'
  | 'file.restart'
  | 'file.save'
  | NewObjectActionId
  | 'navigate.chats'
  | 'navigate.tasks'
  | 'navigate.notes'
  | 'navigate.projects'
  | 'navigate.people'
  | 'navigate.transcripts'
  | 'navigate.papers'
  | 'navigate.sources'
  | 'navigate.calendar'
  | 'navigate.search'
  /** File ▸ New Tab (⌘T): the palette, whose result opens in a new group. */
  | 'navigate.newTab'
  /** ⌘1–⌘8: that tab of the focused group; ⌘9 its last tab. */
  | 'navigate.tab1'
  | 'navigate.tab2'
  | 'navigate.tab3'
  | 'navigate.tab4'
  | 'navigate.tab5'
  | 'navigate.tab6'
  | 'navigate.tab7'
  | 'navigate.tab8'
  | 'navigate.lastTab'
  /** View ▸ Show All Tabs (⌘⇧\): the tab overview. */
  | 'navigate.allTabs'
  | 'navigate.closeOtherTabs'
  | 'navigate.reopenClosedTab'
  | 'navigate.back'
  | 'navigate.forward'
  | 'navigate.nextTab'
  | 'navigate.previousTab'
  | 'navigate.moveTabNextGroup'
  | 'navigate.moveTabPreviousGroup'
  | 'navigate.closeTab'
  | 'object.raw'
  | 'object.id'
  | 'object.history'
  | 'object.pin'
  | 'object.undoDelete'
  /** Edit ▸ Undo/Redo (SM12). Text fields use the web contents undo; otherwise the delete stack. */
  | 'edit.undo'
  | 'edit.redo'
  | 'sync.reindex'
  | 'sync.restartOllama'
  | 'chat.chooseModel'
  | 'view.toggleSidebar'
  /** Edit ▸ Find (SM8): the focused panel's find bar. */
  | 'find.open'
  | 'find.next'
  | 'find.previous'
  | 'find.useSelection'
  /** Insert a live table into the focused note (A8). */
  | 'notes.insertLiveTable'
  /** Edit ▸ Undo Grade (L5). Cmd+Z while reviewing; the menu item has no accelerator so text undo keeps Cmd+Z. */
  | 'edit.undoGrade'
  /** Learn › Review, with the same due count as the Learn badge (C-CARDS-5). */
  | 'learn.review'
  /** Make card from the selection (L7, N22). */
  | 'learn.makeCard'
  /** Chat ▸ Attach Files… (⇧⌘A): the focused chat composer's file picker. */
  | 'chat.attachFiles'
  /** Help ▸ Poutine Help (SM8): the bundled guide in a new group. */
  | 'help.open'
  /** From main's context menu (SM1): `url` opens in a browser panel in a new group. */
  | 'browser.open'
  /** From main's context menu (SM1): `text` is the selection to search the vault for. */
  | 'search.vault'
  | 'open.chat'
  | 'open.object'
  /** From main: a `poutine://` link macOS or a second launch handed the app; `url` is the link. */
  | 'open.link'
  /** From main: a Mac share file could not be opened; `text` is the notice to show. */
  | 'share.failed'

export type PoutineAppCommand = {
  id: PoutineAppCommandId
  path?: string
  objectId?: string
  /** chat.chooseModel from a failed reply: the chat whose model picker opens; without it, the focused chat's. */
  chatId?: string
  text?: string
  html?: string
  url?: string
  imageDataUrl?: string
  /** quickEntry.open from the Mac Share extension: its staged files, read by main after a size check (SM3). */
  files?: InboxImportFile[]
  projectId?: string
  suggestedKind?: 'note' | 'task' | 'task-list'
  source?: QuickEntrySource
  /** quickEntry.open from the Mac Share extension: its file in the share folder, acknowledged after the save or a discard. share.failed: the share whose items failed. */
  shareId?: string
  /** file.createVault: default location (Documents/Poutine) or a user-picked folder. */
  location?: 'default' | 'choose'
  /** Set by main for a key a browser panel's page forwarded, to that panel: the renderer holds it while a modal is open (KF1) and Find acts on that panel. */
  browserPanelId?: string
}
