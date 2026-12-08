import { CalendarDays, CheckCircle2, FileClock, Flag, Folder, ListTodo, NotebookPen, Pin, PinOff, RotateCcw, Trash2, User } from 'lucide-react'
import type { PaperRecord, ProjectRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { DockListItem, DockListItemOverrides, DockListSwipeAction, DockListSwipeActions, RelatedPreviewContext, WorkspaceOpenMode } from '../app/types'
import type { ChatSearchResult } from '../domain/chatSearch'
import type { VaultChatMetadata } from '../services/chatVault'
import type { NoteListRow } from '../services/readModel'
import { markdownExcerptAfterTitle, noteDisplayTitle, transcriptTitle } from '../domain/references'
import { countMetaItemWhenPresent, pinnedMetaItem, tagMetaItems, type DockListMetaItem } from '../domain/objectDockModel'
import type { TaskPreviewModel } from '../domain/objectPreviewModel'
import type { ParentChainProblem } from '../domain/selfParentTree'
import { TaskStatusIcon } from './TaskStatusIcon'
import { objectListTaskOpenSubtaskCountMetaConfig, objectListTaskPreviewAssigneeMetaId, objectListTaskPreviewDueDateClassName, objectListTaskPreviewItemVisible, objectListTaskPreviewMetaConfigs, objectListTaskPreviewStatusClassName } from '../domain/objectListConfig'
import { parseQuickAdd } from '../domain/quickAddTokens'
import { kindUntitledLabel } from '../domain/kindLabels'
import { untitledChatTitle } from '../domain/chatSearch'

/**
 * One list row's facts (R15e): what a per-kind builder decides. `open` opens the row's object; the
 * owner derives `onClick` and `onOpenWithMode` from it. A row carries its title and stored excerpt,
 * never the body (PF2).
 */
export type ListRowInput = Omit<DockListItem, 'onClick' | 'onOpenWithMode' | 'rowAction'> & {
  /** The one button drawn beside the row (a routine run's Retry or Compare, B14). */
  action?: DockListItem['rowAction']
  /** The id of the object this list opened: the row is `selected` when it is this one. */
  selectedId?: string
  open: (id: string, mode?: WorkspaceOpenMode) => void
  /** False when the row opens one way only (no open-with-mode menu). */
  openWithMode?: false
  /**
   * What a sync merge or a hand edit left on the row's parent chain (A2): the row gets the
   * "Fix parent" action, which opens the object where its parent is changed (Move to…).
   */
  parentProblem?: ParentChainProblem['problem']
  body?: never
}

/**
 * The one list-row builder (R15e, UI-2): every `DockListItem` is built here. `overrides` (reorder
 * and hidden preview context, vault scope, metaItems from a read-model row) are spread last. The
 * plain `meta` line stays only on a row with no meta items (A8: one meta builder per row).
 */
export function listRowItem(input: ListRowInput, overrides: DockListItemOverrides = {}): DockListItem {
  const { open, openWithMode, selectedId, parentProblem, action, body: _body, ...row } = input
  const item: DockListItem = {
    ...row,
    ...('selectedId' in input ? { selected: row.id === selectedId } : {}),
    onClick: () => open(row.id),
    ...(openWithMode === false ? {} : { onOpenWithMode: (mode: WorkspaceOpenMode) => open(row.id, mode) }),
    ...(action ? { rowAction: action } : {}),
    ...(parentProblem ? { rowAction: { id: 'fix-parent', label: 'Fix parent', onClick: () => open(row.id) } } : {}),
    ...overrides,
  }
  if (item.metaItems?.length) delete item.meta
  // A list row of an object is a saved object: the list reads it from the vault. A row that sets no
  // context-menu state used to read as unsaved wherever the task, note or project was not also loaded
  // in memory, which disabled Delete, Pin and Archive ("Save before deleting.") in right-click and
  // multi-select. A chat row (and any row that says otherwise) keeps its own state.
  if (item.kind && item.kind !== 'chat' && item.contextMenuState?.saved === undefined) {
    item.contextMenuState = { ...item.contextMenuState, saved: true }
  }
  return item
}

export type ChatDockItemInput = {
  remoteId: string
  title: string
  metadata?: VaultChatMetadata
  selected?: boolean
  metaItems?: DockListItem['metaItems']
}

export function chatDockItem(
  thread: ChatDockItemInput,
  deps: { openChatPanel: (id: string, mode?: WorkspaceOpenMode) => void },
): DockListItem {
  const title = thread.metadata?.title?.trim() || thread.title || untitledChatTitle
  return listRowItem({
    id: thread.remoteId,
    title,
    kind: 'chat',
    selected: thread.selected,
    metaItems: thread.metaItems,
    contextMenuState: {
      saved: Boolean(thread.metadata?.path),
      pinned: thread.metadata?.pinned === true,
      archived: thread.metadata?.archived === true,
      startedOnDeviceId: thread.metadata?.startedOnDeviceId,
      startedOnDeviceName: thread.metadata?.startedOnDeviceName,
    },
    open: deps.openChatPanel,
  })
}

export function chatSearchResultDockItem(
  result: ChatSearchResult,
  deps: { metadata?: VaultChatMetadata; metaItems?: DockListItem['metaItems']; openChatPanel: (id: string, mode?: WorkspaceOpenMode) => void },
): DockListItem {
  const title = deps.metadata?.title?.trim() || result.title || untitledChatTitle
  return listRowItem({
    id: result.remoteId,
    title,
    kind: 'chat',
    metaItems: deps.metaItems,
    contextMenuState: {
      saved: Boolean(deps.metadata?.path),
      pinned: deps.metadata?.pinned === true,
      archived: deps.metadata?.archived === true,
      startedOnDeviceId: deps.metadata?.startedOnDeviceId,
      startedOnDeviceName: deps.metadata?.startedOnDeviceName,
    },
    open: deps.openChatPanel,
  })
}

export interface TaskDockItemDeps {
  openTaskPanel: (id: string, mode?: WorkspaceOpenMode) => void
}

export function taskDockItem(task: TaskRecord, deps: TaskDockItemDeps, overrides: DockListItemOverrides = {}): DockListItem {
  const { openTaskPanel } = deps
  return listRowItem({
    id: task.id,
    title: task.name,
    kind: 'task',
    taskState: { done: task.status === 'done', urgent: Boolean(task.urgent) },
    open: openTaskPanel,
  }, overrides)
}

function taskOpenSubtaskCountMetaItem(count: number): DockListMetaItem | null {
  const taskOpenSubtaskCountMetaConfig = objectListTaskOpenSubtaskCountMetaConfig()
  return countMetaItemWhenPresent(
    taskOpenSubtaskCountMetaConfig.id,
    count,
    taskOpenSubtaskCountMetaConfig.singular,
    <ListTodo size={12} aria-hidden="true" />,
  )
}

export function taskPreviewMetaItems(preview: TaskPreviewModel): DockListItem['metaItems'] {
  const { task } = preview
  const items: Array<DockListMetaItem | null> = [
    objectListTaskPreviewItemVisible(preview.previewItemIds, 'pinned') ? pinnedMetaItem(task.pinned) : null,
    objectListTaskPreviewItemVisible(preview.previewItemIds, 'status') ? {
      id: objectListTaskPreviewMetaConfigs.status.id,
      label: preview.statusLabel,
      icon: <TaskStatusIcon status={task.status} size={12} />,
      className: objectListTaskPreviewStatusClassName(task.status),
    } : null,
    preview.isOverdue ? {
      id: objectListTaskPreviewMetaConfigs.overdue.id,
      label: objectListTaskPreviewMetaConfigs.overdue.label,
      className: objectListTaskPreviewMetaConfigs.overdue.className,
    } : null,
    preview.dueLabel ? {
      id: objectListTaskPreviewMetaConfigs.dueDate.id,
      label: preview.dueLabel,
      icon: <CalendarDays size={12} aria-hidden="true" />,
      className: objectListTaskPreviewDueDateClassName(preview.isOverdue, preview.dueDateMissing),
    } : preview.updatedLabel ? {
      id: objectListTaskPreviewMetaConfigs.updatedAt.id,
      label: preview.updatedLabel,
      icon: <FileClock size={12} aria-hidden="true" />,
      className: objectListTaskPreviewMetaConfigs.updatedAt.className,
    } : null,
    objectListTaskPreviewItemVisible(preview.previewItemIds, 'project') && preview.projectLabel ? {
      id: objectListTaskPreviewMetaConfigs.project.id,
      label: preview.projectLabel,
      icon: <Folder size={12} aria-hidden="true" />,
      className: objectListTaskPreviewMetaConfigs.project.className,
    } : null,
    objectListTaskPreviewItemVisible(preview.previewItemIds, 'urgent') && task.urgent ? {
      id: objectListTaskPreviewMetaConfigs.urgent.id,
      label: objectListTaskPreviewMetaConfigs.urgent.label,
      className: objectListTaskPreviewMetaConfigs.urgent.className,
      tone: objectListTaskPreviewMetaConfigs.urgent.tone,
    } : null,
    ...(objectListTaskPreviewItemVisible(preview.previewItemIds, 'assignees') ? preview.assignees.map((assignee) => ({
      id: objectListTaskPreviewAssigneeMetaId(assignee.id),
      label: preview.assigneeLabel || assignee.label,
      icon: <User size={12} aria-hidden="true" />,
      personId: assignee.id,
    })) : []),
    ...(objectListTaskPreviewItemVisible(preview.previewItemIds, 'tags') ? tagMetaItems(task.tags) : []),
    // A `^name` left in the title (a native capture's, KIND-3: never looked up by name): pick it.
    ...parseQuickAdd(task.name).projects.slice(0, 1).map((name) => ({
      id: 'pick-project',
      label: `Pick project ^${name}`,
      icon: <Folder size={12} aria-hidden="true" />,
      tone: 'info' as const,
      pickProject: name,
    })),
    taskOpenSubtaskCountMetaItem(preview.openSubtaskCount),
  ]
  return items.filter((item): item is DockListMetaItem => Boolean(item))
}

export interface NoteRowDockItemDeps {
  noteListRowMetaItems: (row: NoteListRow, options?: { hiddenPreviewContext?: RelatedPreviewContext }) => DockListItem['metaItems']
  openNotePanel: (id: string, mode?: WorkspaceOpenMode) => void
}

/** A read-model note row's dock item: its stored title and excerpt line, never the body (PF2, READ-1). */
export function noteRowDockItem(row: NoteListRow, deps: NoteRowDockItemDeps, overrides: DockListItemOverrides = {}): DockListItem {
  const { noteListRowMetaItems, openNotePanel } = deps
  return listRowItem({
    id: row.id,
    title: noteDisplayTitle(row.title),
    excerpt: markdownExcerptAfterTitle(row.excerpt),
    metaItems: noteListRowMetaItems(row, { hiddenPreviewContext: overrides.hiddenPreviewContext }),
    kind: 'note',
    open: openNotePanel,
  }, overrides)
}

export interface ProjectDockItemDeps {
  projectListMetaItems: (projectId: string, options?: { hiddenPreviewContext?: RelatedPreviewContext }) => DockListItem['metaItems']
  openProjectPanel: (projectId: string, mode?: WorkspaceOpenMode) => void
}

export function projectDockItem(project: ProjectRecord, deps: ProjectDockItemDeps, overrides: DockListItemOverrides = {}): DockListItem {
  const { projectListMetaItems, openProjectPanel } = deps
  return listRowItem({
    id: project.id,
    title: project.name,
    metaItems: projectListMetaItems(project.id, { hiddenPreviewContext: overrides.hiddenPreviewContext }),
    kind: 'project',
    className: 'dock-row-hierarchical',
    open: openProjectPanel,
  }, overrides)
}

export interface TranscriptDockItemDeps {
  transcriptPreviewMetaItems: (record: TranscriptRecord, options?: { includeDate?: boolean; hiddenPreviewContext?: RelatedPreviewContext }) => DockListItem['metaItems']
  openTranscriptPanel: (id: string, mode?: WorkspaceOpenMode) => void
}

export function transcriptDockItem(record: TranscriptRecord, deps: TranscriptDockItemDeps, overrides: DockListItemOverrides = {}): DockListItem {
  const { transcriptPreviewMetaItems, openTranscriptPanel } = deps
  return listRowItem({
    id: record.id,
    title: transcriptTitle(record),
    metaItems: transcriptPreviewMetaItems(record, { includeDate: true, hiddenPreviewContext: overrides.hiddenPreviewContext }),
    kind: 'transcript',
    className: 'dock-row-muted-surface',
    open: openTranscriptPanel,
  }, overrides)
}

function pagePreviewTitle(record: PaperRecord) {
  return record.name.trim() || kindUntitledLabel('paper')
}

export interface PaperDockItemDeps {
  openPaperPanel: (id: string, mode?: WorkspaceOpenMode) => void
}

export function paperDockItem(record: PaperRecord, deps: PaperDockItemDeps, overrides: DockListItemOverrides = {}): DockListItem {
  const { openPaperPanel } = deps
  return listRowItem({
    id: record.id,
    title: pagePreviewTitle(record),
    kind: 'paper',
    className: 'page-list-row',
    open: openPaperPanel,
  }, overrides)
}

/** What a row's swipe actions act on and with (SM16): the row's object state and the dock list's handlers. */
export type ListRowSwipeInput = {
  /** The kind's swipe action ids, in `object-actions.yaml` order (`objectSwipeActionIds`). */
  actionIds: readonly string[]
  /** Whether the row's object is loaded (the New Task / New Note actions need it). */
  loaded: boolean
  done: boolean
  urgent: boolean
  pinned: boolean
  /** The pin flag cannot change on this object (the Inbox). */
  pinLocked: boolean
  /** The delete owner's answer for the row (`objectDeleteAction`, which carries the undo). */
  removal?: { onDelete: (() => void) | undefined }
  newTask: () => void
  newNote: () => void
  /** The task-completion path: flips done through `taskStatusDraftPatch`. */
  toggleDone: () => void
  toggleUrgent: () => void
  togglePin: () => void
}

/**
 * The one swipe hook of the list-row owner (SM16, UI-2): a row's leading actions (a right swipe:
 * Done or Reopen) and trailing actions (a left swipe: the kind's other actions, then Delete last).
 * The dock list renders what this returns; no other module builds a swipe action.
 */
export function listRowSwipeActions(input: ListRowSwipeInput): DockListSwipeActions | undefined {
  const action = (actionId: string): DockListSwipeAction | null => {
    switch (actionId) {
      case 'newTask':
        return input.loaded ? { id: 'new-task', label: 'New Task', icon: <ListTodo size={16} aria-hidden="true" />, haptic: 'medium', onClick: input.newTask } : null
      case 'newNote':
        return input.loaded ? { id: 'new-note', label: 'New Note', icon: <NotebookPen size={16} aria-hidden="true" />, haptic: 'medium', onClick: input.newNote } : null
      case 'toggleDone': {
        const nextDone = !input.done
        return {
          id: 'toggle-done',
          label: nextDone ? 'Done' : 'Reopen',
          icon: nextDone ? <CheckCircle2 size={16} aria-hidden="true" /> : <RotateCcw size={16} aria-hidden="true" />,
          tone: nextDone ? 'success' : 'default',
          haptic: nextDone ? 'success' : 'medium',
          onClick: input.toggleDone,
        }
      }
      case 'toggleUrgent':
        return { id: 'toggle-urgent', label: input.urgent ? 'Unurgent' : 'Urgent', icon: <Flag size={16} aria-hidden="true" />, tone: input.urgent ? 'default' : 'urgent', haptic: 'medium', onClick: input.toggleUrgent }
      case 'pin':
        if (input.pinLocked) return null
        return {
          id: 'toggle-pin',
          label: input.pinned ? 'Unpin' : 'Pin',
          icon: input.pinned ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />,
          haptic: 'medium',
          onClick: input.togglePin,
        }
      default:
        return null
    }
  }
  const right = input.actionIds.filter((actionId) => actionId === 'toggleDone').flatMap((actionId) => action(actionId) ?? [])
  const left = input.actionIds.filter((actionId) => actionId !== 'toggleDone').flatMap((actionId) => action(actionId) ?? [])
  const onDelete = input.removal?.onDelete
  if (onDelete) left.push({ id: 'delete', label: 'Delete', icon: <Trash2 size={16} aria-hidden="true" />, tone: 'urgent', haptic: 'medium', onClick: onDelete })
  if (!left.length && !right.length) return undefined
  return { left, right }
}
