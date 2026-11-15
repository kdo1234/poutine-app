import { useRef, useState, type ComponentProps, type KeyboardEvent } from 'react'
import { AddTaskRow } from './AddTaskRow'
import { AddNoteRow } from './AddNoteRow'
import type { InlineNoteScope } from '../domain/inlineNoteScope'
import type { RowPillAction } from '../app/types'
import type { QuickAddDictation, QuickAddSearches, QuickAddTagSearch } from './QuickAddField'
import { DockListSelectionToggle, DockLoadMoreButton } from './DockListControls'
import type { InlineTaskScope } from '../domain/inlineTaskScope'
import { dockListPaging } from './dockListPaging'
import { listWindowFocusFor } from './useListWindow'
import { openModeForClick, type OpenClickEvent } from '../app/openModeForClick'
import { projectTreeTargetKey } from './virtualizedDockListModel'
import { ObjectListScroller, ObjectPreviewContent, ObjectPreviewRow, SelectionCheckbox } from './ObjectList'
import { runRowMove } from './objectListRowMove'
import { announceAppStatus, reportUiPromiseFailure } from '../app/appNoticeStore'
import { isSelectAllKey } from '../app/keyboardMatch'
import type { VirtualizedDockRoving } from './VirtualizedDockList'
import { taskStatusDraftPatch } from '../app/appHelpers'
import { cx } from '../app/uiText'
import { platformUiPolicy } from '../app/platformPolicy'
import type { DockListItem, DockListItemKind, DockListMore, DockRowMove, WorkspaceSection } from '../app/types'
import type { ObjectKind, TaskRecord, WorkspaceObject } from '../domain/types'
import type { ActionRegistry } from '../app/actions/actionRegistry'
import { createObjectAction, objectActionTarget } from '../app/actions/objectActions'
import { shellCallbacks } from '../app/actions/shellActions'
import type { KindRecords } from '../domain/workspaceObjects'
import { objectFlagToggleLocked } from '../domain/inboxProject'
import { uiHooks } from '../app/kindHooks/uiHooks.generated'
import { kindHookIfDeclared, type DockDragDrop } from '../app/kindHooks/kindHooks'
import { isObjectKind } from '../domain/objectKindConfig'
import { objectListKindForSection, objectListRowsMultiline, type ObjectListFiltersByKind } from '../domain/objectListConfig'
import { saveObjectRequest, type ObjectMutationReport, type SaveObjectRequest } from '../app/objectMutationCoordinator'
import { objectSchemas } from '../domain/objectSchemas'
import { objectSwipeActionIds } from '../domain/ruleAdapters'
import { listRowSwipeActions } from './dockItem'
import { pickTaskProject } from '../app/pickTaskProject'
import type { ProjectPickPopover as ProjectPickPopoverType } from './ProjectPickPopover'
import { preloadableLazy } from './preloadableLazy'
import { nowDate } from '../domain/dateKeys'

// Lazy: the picker pulls the reference list parts (DynamicPickerInput) that the startup chunk stays without.
const ProjectPickPopover = preloadableLazy<ComponentProps<typeof ProjectPickPopoverType>>('ProjectPickPopover', async () => (await import('./ProjectPickPopover')).ProjectPickPopover)

const listPageSize = 100


export interface UseDockListDeps {
  records: KindRecords
  workspaceReady: boolean
  dragDrop: DockDragDrop
  isObjectContextMenuTarget: (item: DockListItem) => boolean
  isWorkspaceObjectPersisted: (objectId: string | undefined) => boolean
  resolveWorkspaceObject?: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  publishLoadedWorkspaceObject: (kind: ObjectKind, object: WorkspaceObject) => void
  /** The add row's `@` person and `^` project searches (READ-1). */
  quickAddSearches?: QuickAddSearches
  /** The add row's `#` tags in use (READ-1). */
  quickAddTagSearch?: QuickAddTagSearch
  /** The add rows' mic and dictated-name chooser. */
  quickAddDictation?: QuickAddDictation
  /**
   * The registry whose `object.delete` binding is the trailing Delete. Optional: the dock hook runs
   * before the composite that owns the registry, and the shell assigns the ref afterwards.
   */
  actionsRef?: { readonly current: ActionRegistry | undefined }
  vaultId: string
  currentUserId: string
  objectListFiltersByKind: ObjectListFiltersByKind
  workspaceSearch: Record<WorkspaceSection, string>
}

export function useDockList(deps: UseDockListDeps) {
  const {
    records, workspaceReady, dragDrop,
    isObjectContextMenuTarget,
    isWorkspaceObjectPersisted, resolveWorkspaceObject, saveObjectMutation, publishLoadedWorkspaceObject, quickAddSearches, quickAddTagSearch, quickAddDictation, actionsRef, vaultId, currentUserId,
    objectListFiltersByKind, workspaceSearch,
  } = deps
  // The app shell's device class (resolved before the shell renders, like AppShellInner's policy).
  const { previewRowPeopleOpenable } = platformUiPolicy()
  /** The shell's open and create actions, run through the registry (APP-1); absent until the shell has built it. */
  const shell = () => actionsRef?.current ? shellCallbacks(actionsRef.current) : undefined
  // A task row's "Pick project ^name" picker: one at a time, at the pill that opened it.
  const [projectPick, setProjectPick] = useState<{ taskId: string; name: string; anchor: HTMLElement } | null>(null)
  const [dockListSelectionModes, setDockListSelectionModes] = useState<Record<string, boolean>>({})
  const [dockListSelections, setDockListSelections] = useState<Record<string, string[]>>({})
  // Each list's selection anchor (useListSelection, R7c): the row last toggled without Shift, where a
  // Shift-click or Shift-arrow range starts.
  const selectionAnchorsRef = useRef<Record<string, string>>({})
  const [listPageCounts, setListPageCounts] = useState<Record<string, number>>({})

  function dockListItemSelectionKey(item: DockListItem | undefined) {
    // Another mounted vault's row never joins a selection (batch actions act on the primary vault).
    return item?.kind && !item.foreignVault ? `${item.kind}:${item.id}` : ''
  }

  /** A row's React key: copied vaults share object ids, so merged rows key by (vault, kind, id). */
  function dockListRowKey(item: DockListItem) {
    return `${item.vaultId ?? ''}|${item.kind ?? ''}:${item.id}`
  }

  function objectReferencePayloadForDockItem(item: DockListItem) {
    if (!item.kind) return null
    return {
      id: item.id,
      kind: item.kind,
      title: item.title,
    }
  }

  function setDockListSelectionMode(listKey: string, enabled: boolean) {
    setDockListSelectionModes((current) => ({ ...current, [listKey]: enabled }))
    if (!enabled) setDockListSelections((current) => ({ ...current, [listKey]: [] }))
  }

  function toggleDockListSelectionFromClick(listKey: string, items: DockListItem[], item: DockListItem, shiftKey: boolean) {
    const selectionKey = dockListItemSelectionKey(item)
    if (!selectionKey) return
    setDockListSelections((current) => {
      const selected = new Set(current[listKey] ?? [])
      const nextSelectedState = !selected.has(selectionKey)
      const targetIndex = items.findIndex((candidate) => dockListItemSelectionKey(candidate) === selectionKey)
      if (!shiftKey) selectionAnchorsRef.current[listKey] = selectionKey
      if (shiftKey && targetIndex >= 0) {
        const anchorKey = selectionAnchorsRef.current[listKey]
        let anchorIndex = anchorKey ? items.findIndex((candidate) => dockListItemSelectionKey(candidate) === anchorKey) : -1
        if (anchorIndex === targetIndex) anchorIndex = -1
        const selectedAt = (index: number) => {
          const key = dockListItemSelectionKey(items[index])
          return Boolean(key) && selected.has(key)
        }
        // No anchor yet (or the anchor row is gone): the nearest selected row in either direction.
        for (let distance = 1; distance < items.length && anchorIndex < 0; distance += 1) {
          const above = targetIndex - distance
          const below = targetIndex + distance
          if (above >= 0 && selectedAt(above)) anchorIndex = above
          else if (below < items.length && selectedAt(below)) anchorIndex = below
        }
        if (anchorIndex >= 0) {
          const start = Math.min(anchorIndex, targetIndex)
          const end = Math.max(anchorIndex, targetIndex)
          for (let index = start; index <= end; index += 1) {
            const key = dockListItemSelectionKey(items[index])
            if (!key) continue
            if (nextSelectedState) selected.add(key)
            else selected.delete(key)
          }
          return { ...current, [listKey]: Array.from(selected) }
        }
      }
      if (nextSelectedState) selected.add(selectionKey)
      else selected.delete(selectionKey)
      return { ...current, [listKey]: Array.from(selected) }
    })
  }

  /** The rows a batch may act on: a row of another mounted vault never joins one. */
  function selectableDockListKeys(items: readonly DockListItem[]) {
    return items.filter((item) => item.kind && !item.foreignVault).map(dockListItemSelectionKey).filter(Boolean)
  }

  /** Shift-arrow in selection mode: the rows from the anchor (or the row the move left) to `to` join the selection. */
  function extendDockListSelection(listKey: string, items: readonly DockListItem[], from: number, to: number) {
    const fromKey = dockListItemSelectionKey(items[from])
    const anchorKey = selectionAnchorsRef.current[listKey] ?? fromKey
    if (anchorKey) selectionAnchorsRef.current[listKey] = anchorKey
    const anchorAt = items.findIndex((item) => dockListItemSelectionKey(item) === anchorKey)
    const start = Math.min(anchorAt < 0 ? from : anchorAt, to)
    const end = Math.max(anchorAt < 0 ? from : anchorAt, to)
    const range = new Set(selectableDockListKeys(items.slice(start, end + 1)))
    setDockListSelections((current) => ({ ...current, [listKey]: [...new Set([...(current[listKey] ?? []), ...range])] }))
  }

  /** The list's keys (R7c): one Tab stop with arrow roving; in selection mode Shift-arrows extend and ⌘A selects every row. */
  function dockListRoving(listKey: string, items: readonly DockListItem[], selectionMode: boolean): VirtualizedDockRoving<DockListItem> {
    return {
      selector: '.dock-row',
      label: (item) => item.title,
      onMove: (from, to, event) => {
        if (selectionMode && event.shiftKey) extendDockListSelection(listKey, items, from, to)
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (!selectionMode || !isSelectAllKey(event)) return
        event.preventDefault()
        setDockListSelections((current) => ({ ...current, [listKey]: selectableDockListKeys(items) }))
      },
    }
  }

  function dockListSelectionTargets(listKey: string, items: DockListItem[], fallback: DockListItem) {
    const selected = new Set(dockListSelections[listKey] ?? [])
    const fallbackKey = dockListItemSelectionKey(fallback)
    const targetItems = selected.has(fallbackKey)
      ? items.filter((item) => selected.has(dockListItemSelectionKey(item)))
      : [fallback]
    return targetItems
      .filter((item): item is DockListItem & { kind: DockListItemKind } => Boolean(item.kind))
      .map((item) => ({
        kind: item.kind,
        id: item.id,
        title: item.title,
        saved: item.contextMenuState?.saved,
        pinned: item.contextMenuState?.pinned,
        archived: item.contextMenuState?.archived,
        startedOnDeviceId: item.contextMenuState?.startedOnDeviceId,
        startedOnDeviceName: item.contextMenuState?.startedOnDeviceName,
        onGo: item.onClick,
        onOpenWithMode: item.onOpenWithMode,
      }))
  }

  function objectForSwipeAction(kind: ObjectKind, id: string) {
    const list: readonly WorkspaceObject[] = records[kind]
    return list.find((record) => record.id === id)
  }

  async function resolveObjectForSwipeAction(kind: ObjectKind, id: string) {
    return objectForSwipeAction(kind, id) ?? await resolveWorkspaceObject?.(kind, id) ?? null
  }

  function setObjectPinnedFromSwipe(kind: ObjectKind, object: WorkspaceObject, value: boolean) {
    if (!workspaceReady) return
    const saved = isWorkspaceObjectPersisted(object.id)
    const stamped = {
      ...object,
      updatedAt: saved ? nowDate().toISOString() : object.updatedAt,
    }
    const updated = { ...stamped, pinned: value }
    if (saved) {
      void saveObjectMutation(saveObjectRequest(kind, updated, object, 'orchestrator'))
      return
    }
    publishLoadedWorkspaceObject(kind, updated)
  }

  function setObjectPinnedFromSwipeById(kind: ObjectKind, id: string, value: boolean) {
    void (async () => {
      const pending = resolveObjectForSwipeAction(kind, id)
      let object: Awaited<typeof pending>
      try {
        object = await pending
      } catch (error) {
        reportUiPromiseFailure(error)
        return
      }
      if (object) setObjectPinnedFromSwipe(kind, object, value)
    })()
  }

  function saveTaskFromSwipe(task: TaskRecord, patch: Partial<TaskRecord>) {
    if (!workspaceReady) return
    const record = { ...task, ...patch, updatedAt: nowDate().toISOString() }
    if (isWorkspaceObjectPersisted(task.id)) {
      void saveObjectMutation(saveObjectRequest('task', record, task, 'orchestrator'))
      return
    }
    publishLoadedWorkspaceObject('task', record)
  }

  function saveTaskFromSwipeById(id: string, patchForTask: (task: TaskRecord) => Partial<TaskRecord>) {
    void (async () => {
      const pending = resolveObjectForSwipeAction('task', id)
      let object: Awaited<typeof pending>
      try {
        object = await pending
      } catch (error) {
        reportUiPromiseFailure(error)
        return
      }
      if (object) saveTaskFromSwipe(object as TaskRecord, patchForTask(object as TaskRecord))
    })()
  }

  // Shared status mutation used by the task board view when a card is dropped
  // on a column; same taskStatusDraftPatch + saveObjectMutation path as the
  // dock-list done toggle.
  function saveTaskStatusById(id: string, status: TaskRecord['status']) {
    void (async () => {
      const pending = resolveObjectForSwipeAction('task', id)
      let object: Awaited<typeof pending>
      try {
        object = await pending
      } catch (error) {
        reportUiPromiseFailure(error)
        return
      }
      const task = object as TaskRecord | null
      if (!task || task.status === status) return
      saveTaskFromSwipe(task, taskStatusDraftPatch(status, undefined, task, currentUserId))
    })()
  }

  /** The row's trailing Delete: the `object.delete` binding (confirm and undo included), absent until the registry exists or when the object is neither loaded nor saved. */
  function deleteRemoval(kind: ObjectKind, id: string) {
    const binding = actionsRef?.current?.bindingFor('object.delete', objectActionTarget(kind, id, vaultId))
    return binding ? { onDelete: binding.run } : undefined
  }

  /** New-object options that reference the row: the new kind's field that refers to the row's kind (a person's task: `assignees`). */
  function newObjectReferencing(newKind: ObjectKind, item: DockListItem): Record<string, unknown> {
    const field = objectSchemas[newKind].fields.find((candidate) => candidate.references === item.kind)
    if (!field) return {}
    return { [field.key]: field.type === 'id[]' ? [item.id] : item.id }
  }

  /** The row's swipe actions, from the list-row owner (SM16): the kind's ids, the delete owner, the task-completion path. */
  function swipeActionsForDockItem(item: DockListItem): DockListItem['swipeActions'] {
    if (!item.kind || item.disabled || item.foreignVault || !workspaceReady) return undefined
    if (!isObjectKind(item.kind)) return undefined
    const kind = item.kind
    const object = objectForSwipeAction(kind, item.id)
    // The loaded task, else the row's own state (any task of the vault, READ-1).
    const task = object as TaskRecord | undefined
    const pinned = Boolean(object?.pinned ?? item.contextMenuState?.pinned)
    return listRowSwipeActions({
      actionIds: objectSwipeActionIds(kind),
      loaded: Boolean(object),
      done: task ? task.status === 'done' : item.taskState?.done ?? false,
      urgent: task ? Boolean(task.urgent) : item.taskState?.urgent ?? false,
      pinned,
      pinLocked: objectFlagToggleLocked({ id: item.id }, 'pinned'),
      removal: deleteRemoval(kind, item.id),
      newTask: () => { if (actionsRef?.current) void createObjectAction(actionsRef.current, 'task', newObjectReferencing('task', item)) },
      newNote: () => { if (actionsRef?.current) void createObjectAction(actionsRef.current, 'note', newObjectReferencing('note', item)) },
      toggleDone: () => saveTaskFromSwipeById(item.id, (resolvedTask) => {
        const resolvedNextDone = resolvedTask.status !== 'done'
        return taskStatusDraftPatch(resolvedNextDone ? 'done' : 'open', undefined, resolvedTask, currentUserId)
      }),
      toggleUrgent: () => saveTaskFromSwipeById(item.id, (resolvedTask) => ({ urgent: !resolvedTask.urgent })),
      togglePin: () => setObjectPinnedFromSwipeById(kind, item.id, !pinned),
    })
  }

  function renderDockListSelectionToggle(listKey: string, items: DockListItem[]) {
    const selectableCount = items.filter((item) => item.kind && !item.foreignVault).length
    if (selectableCount === 0) return null
    const enabled = Boolean(dockListSelectionModes[listKey])
    const selectedCount = (dockListSelections[listKey] ?? []).length
    return (
      <DockListSelectionToggle
        enabled={enabled}
        selectedCount={selectedCount}
        onToggle={() => setDockListSelectionMode(listKey, !enabled)}
        onSelectAll={() => setDockListSelections((current) => ({ ...current, [listKey]: selectableDockListKeys(items) }))}
      />
    )
  }

  // Arrow keys move through the list's rows (its model), not the mounted DOM rows: a windowed list
  // mounts the target, scrolls it into view and focuses it, even far out of view.
  function focusProjectTreeTarget(current: HTMLElement, item: DockListItem, rows: readonly DockListItem[] | undefined, move: 'next' | 'previous' | 'parent') {
    const treeRows = (rows ?? []).map((row) => ({ key: dockListRowKey(row), project: Boolean(row.projectTree), level: row.projectTree?.depth ?? 0 }))
    const target = projectTreeTargetKey(treeRows, dockListRowKey(item), move)
    if (target) listWindowFocusFor(current)?.focusRow(target, '.dock-row')
  }

  // A row opens through the one click mapping: plain = new group, Cmd or middle = same group,
  // Opt = replace. A row that opens one way only runs its own onClick.
  function openDockRow(item: DockListItem, event: OpenClickEvent) {
    if (item.onOpenWithMode) item.onOpenWithMode(openModeForClick(event))
    else item.onClick()
  }

  /** The row's acting pills as menu entries (A11-2: the pills are spans the keyboard cannot reach). */
  function rowPillActions(item: DockListItem, onSelectTag: ((tag: string) => void) | undefined, anchor: HTMLElement): RowPillAction[] {
    return (item.metaItems ?? []).flatMap((meta): RowPillAction[] => {
      if (meta.pickProject) {
        const name = meta.pickProject
        return [{ key: 'pick-project', label: `Pick a project for ^${name}`, run: () => setProjectPick({ taskId: item.id, name, anchor }) }]
      }
      if (meta.tag && onSelectTag) {
        const tag = meta.tag
        return [{ key: `tag:${tag}`, label: `Show only tag ${tag}`, run: () => onSelectTag(tag) }]
      }
      return []
    })
  }

  function renderDockRow(item: DockListItem, options: { listKey?: string; items?: DockListItem[]; selectionMode?: boolean; selected?: boolean; tabStop?: boolean; onSelectTag?: (tag: string) => void } = {}) {
    const dragEnabled = workspaceReady && !(item.disabled ?? false)
    const primaryRow = !item.foreignVault
    const rowDrag = primaryRow && item.kind && isObjectKind(item.kind) ? kindHookIfDeclared(uiHooks, item.kind, 'dockRowDrag')?.(item, dragEnabled, { dragDrop }) : undefined
    const objectReferenceDragPayload = objectReferencePayloadForDockItem(item)
    const objectReferenceDragEnabled = Boolean(objectReferenceDragPayload) && workspaceReady && !(item.disabled ?? false) && !item.foreignVault
    const contextMenuTarget = isObjectContextMenuTarget(item)
    const rowMove = rowDrag?.reorderable && !options.selectionMode && options.items ? rowDrag.keyboardMove?.(options.items) : undefined
    // X8: the context menu (right click, long press, VoiceOver) offers the same moves, spoken alike.
    const rowMoves = rowMove ? { moves: rowMove.moves, onMove: (wanted: DockRowMove) => runRowMove(rowMove, wanted, item.title, announceAppStatus) } : undefined
    const rowClassName = cx(
      rowDrag?.reorderable && 'dock-row-reorderable',
      primaryRow && (dragDrop.draggedTaskId === item.id || dragDrop.draggedProjectId === item.id || dragDrop.draggedNoteId === item.id) && 'dock-row-drag-source',
      rowDrag?.dropTarget && 'dock-row-drop-target',
      primaryRow && ((dragDrop.taskOrderDropTarget?.taskId === item.id && dragDrop.taskOrderDropTarget.position === 'before') || (dragDrop.noteDropTarget?.noteId === item.id && dragDrop.noteDropTarget.position === 'before')) && 'dock-row-drop-before',
      primaryRow && ((dragDrop.taskOrderDropTarget?.taskId === item.id && dragDrop.taskOrderDropTarget.position === 'after') || (dragDrop.noteDropTarget?.noteId === item.id && dragDrop.noteDropTarget.position === 'after')) && 'dock-row-drop-after',
    )
    return (
      <ObjectPreviewRow
        key={dockListRowKey(item)}
        item={{ ...item, swipeActions: swipeActionsForDockItem(item) }}
        disabled={item.disabled ?? !workspaceReady}
        rowClassName={rowClassName}
        selectionMode={options.selectionMode}
        selected={options.selected}
        tabIndex={options.tabStop === undefined ? undefined : options.tabStop ? 0 : -1}
        contextHighlighted={contextMenuTarget}
        onKeyDown={(event) => {
          const tree = item.projectTree
          if (!tree || options.selectionMode) return
          // Finder list-view keys (A7): Right expands, or moves into an open row's first child (a
          // leaf stays); Left collapses, or moves to the parent. Up/Down/Home/End are the list's roving.
          if (event.key === 'ArrowRight') {
            event.preventDefault()
            if (tree.hasChildren && !tree.expanded) tree.onToggle()
            else if (tree.hasChildren) focusProjectTreeTarget(event.currentTarget, item, options.items, 'next')
            return
          }
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            if (tree.hasChildren && tree.expanded) tree.onToggle()
            else focusProjectTreeTarget(event.currentTarget, item, options.items, 'parent')
          }
        }}
        onClick={(event) => {
          if (options.selectionMode && item.kind && options.listKey && options.items) {
            event.preventDefault()
            event.stopPropagation()
            // Another mounted vault's row cannot join a batch acting on the primary vault.
            if (item.foreignVault) return
            toggleDockListSelectionFromClick(options.listKey, options.items, item, event.shiftKey)
            return
          }
          openDockRow(item, event)
        }}
        onAuxClick={item.onOpenWithMode && !options.selectionMode ? (event) => {
          if (event.button !== 1) return
          event.preventDefault()
          openDockRow(item, event)
        } : undefined}
        onContextMenu={item.kind && !item.foreignVault ? (event) => options.selectionMode && options.listKey && options.items
          ? shell()?.openObjectContextMenuForTargets(event, item, dockListSelectionTargets(options.listKey, options.items, item))
          : shell()?.openObjectContextMenu(event, item, { moves: rowMoves, pillActions: rowPillActions(item, options.onSelectTag, event.currentTarget) }) : undefined}
        draggable={!options.selectionMode && objectReferenceDragEnabled}
        onDragStart={rowDrag?.start ?? (objectReferenceDragPayload
          ? (event) => dragDrop.beginObjectReferenceDrag(event, objectReferenceDragPayload)
          : undefined)}
        onDragEnd={objectReferenceDragEnabled ? dragDrop.resetDragState : undefined}
        onDragOver={rowDrag?.over}
        onDragLeave={rowDrag?.leave}
        onDrop={rowDrag?.drop}
        selectionCheckbox={options.selectionMode && item.kind ? <SelectionCheckbox selected={Boolean(options.selected)} /> : null}
        move={rowMove}
        onMoveAnnounce={announceAppStatus}
      >
        <ObjectPreviewContent
          item={item}
          onOpenPerson={previewRowPeopleOpenable ? (personId) => shell()?.openObjectKindPanel('person', personId) : undefined}
          onSelectTag={options.onSelectTag}
          onPickProject={(name, anchor) => setProjectPick({ taskId: item.id, name, anchor })}
        />
        {projectPick?.taskId === item.id ? (
          <ProjectPickPopover
            anchor={projectPick.anchor}
            name={projectPick.name}
            search={quickAddSearches?.['^']}
            onDismiss={() => setProjectPick(null)}
            onPick={(reference) => {
              const { taskId, name } = projectPick
              setProjectPick(null)
              void pickTaskProject(taskId, reference.id, name, {
                resolve: (id) => resolveWorkspaceObject?.('task', id) ?? Promise.resolve(null),
                saveObjectMutation,
              }).catch(reportUiPromiseFailure)
            }}
          />
        ) : null}
      </ObjectPreviewRow>
    )
  }

  function listPaginationLimit(paginationKey: string | undefined) {
    return paginationKey ? listPageCounts[paginationKey] ?? listPageSize : listPageSize
  }

  function loadMoreListItems(paginationKey: string) {
    setListPageCounts((current) => ({ ...current, [paginationKey]: (current[paginationKey] ?? listPageSize) + listPageSize }))
  }

  function relatedPaginationKey(heading: string, items: DockListItem[]) {
    const ids = items.map((item) => item.id)
    return `related:${heading}:${ids.length}:${ids.slice(0, 8).join(',')}:${ids.slice(-8).join(',')}`
  }

  function mainListPaginationKey(section: WorkspaceSection, items: DockListItem[], options: { filters?: unknown } = {}) {
    const kind = objectListKindForSection(section)
    const filterKey = options.filters !== undefined
      ? JSON.stringify(options.filters)
      : kind
        ? JSON.stringify(objectListFiltersByKind[kind])
        : workspaceSearch[section]
    return `main:${section}:${filterKey}:${items.length}:${items.slice(0, 8).map((item) => item.id).join(',')}:${items.slice(-8).map((item) => item.id).join(',')}`
  }

  function renderAddNoteRow(scope: InlineNoteScope) {
    if (!actionsRef) return null
    return <AddNoteRow scope={scope} disabled={!workspaceReady} searches={quickAddSearches} tagSearch={quickAddTagSearch} dictation={quickAddDictation} onCreate={(body, noteScope, options) => shell()?.createInlineNote(body, noteScope, options)} />
  }

  function renderAddTaskRow(scope: InlineTaskScope) {
    if (!actionsRef) return null
    return <AddTaskRow scope={scope} disabled={!workspaceReady} searches={quickAddSearches} tagSearch={quickAddTagSearch} dictation={quickAddDictation} onCreate={(name, taskScope, options) => shell()?.createInlineTask(name, taskScope, options)} />
  }

  function renderDockList(items: DockListItem[], options: { emptyLabel?: string; className?: string; paginationKey?: string; more?: DockListMore; addTask?: InlineTaskScope; addNote?: InlineNoteScope; onSelectTag?: (tag: string) => void } = {}) {
    const listKey = options.paginationKey ?? `list:${items.map((item) => dockListItemSelectionKey(item) || item.id).join(',')}`
    // A list with more rows at its source pages under its stable key (its item-derived
    // key changes as pages arrive, which would reset the revealed count).
    const pageKey = options.more?.key ?? options.paginationKey
    const paging = dockListPaging({ fetched: items.length, clientLimit: pageKey ? listPaginationLimit(pageKey) : null, more: options.more })
    const visibleItems = items.slice(0, paging.visible)
    const loadMore = paging.loadMore && pageKey ? (
      <DockLoadMoreButton
        shown={paging.loadMore.shown}
        total={paging.loadMore.total}
        label={options.more?.label}
        onClick={() => {
          if (paging.loadMore?.fetch) options.more?.onLoadMore()
          loadMoreListItems(pageKey)
        }}
      />
    ) : null
    const selectionMode = Boolean(dockListSelectionModes[listKey])
    const selected = new Set(dockListSelections[listKey] ?? [])
    const addRow = options.addTask ? renderAddTaskRow(options.addTask) : options.addNote ? renderAddNoteRow(options.addNote) : null
    return (
      <>
      {addRow}
      <ObjectListScroller
        className={options.className}
        items={visibleItems}
        itemKey={dockListRowKey}
        estimateRowHeight={itemHeightForDockList(visibleItems)}
        emptyLabel={options.emptyLabel}
        footer={loadMore}
        // A project hierarchy is a tree (A7); a search's flat results are not.
        role={visibleItems.some((item) => item.projectTree) ? 'tree' : undefined}
        ariaLabel={visibleItems.some((item) => item.projectTree) ? 'Projects' : undefined}
        roving={dockListRoving(listKey, visibleItems, selectionMode)}
      >
        {(item, _index, row) => renderDockRow(item, {
          listKey,
          items,
          selectionMode,
          selected: selected.has(dockListItemSelectionKey(item)),
          tabStop: row.tabStop,
          onSelectTag: options.onSelectTag,
        })}
      </ObjectListScroller>
      </>
    )
  }

  function itemHeightForDockList(items: DockListItem[]) {
    return items.some((item) => objectListRowsMultiline(item.kind)) ? 84 : 70
  }

  function clearSearchPagination() {
    setListPageCounts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('main:search'))))
  }

  return { renderDockList, renderAddTaskRow, renderAddNoteRow, renderDockListSelectionToggle, mainListPaginationKey, relatedPaginationKey, clearSearchPagination, saveTaskStatusById }
}
