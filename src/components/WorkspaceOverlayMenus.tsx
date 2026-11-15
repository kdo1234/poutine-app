import { shellCallbacks } from '../app/actions/shellActions'
import { objectActionTarget, runObjectAction } from '../app/actions/objectActions'
import { openChatWithContextAction } from '../app/actions/chatActions'
import { Fragment, type ReactNode } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { Copy } from 'lucide-react'
import { MenuItem } from './FormAtoms'
import { ObjectContextMenu } from './ObjectContextMenu'
import { AnchoredPopover } from './AnchoredPopover'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { useMotionPresenceValue } from './motionHooks'
import { objectFlagChangeLockReason } from '../domain/inboxProject'
import type { ObjectKind } from '../domain/types'
import type {
  DockListItemKind,
  ObjectChatMenuState,
  ObjectContextMenuState,
  OpenPanelMenuState,
  IdPopoverState,
  WorkspaceOpenMode,
} from '../app/types'
import { chatLockReason, setVaultChatArchived, setVaultChatPinned } from '../services/chatVault'
import { publishAppNotice } from '../app/appNoticeStore'
import { chatSaveFailedNotice } from '../domain/appNotices'
import type { ChatDeleteApi } from '../app/orchestrators/chatDeleteOrchestrator'
import { chatTabTitleText } from './assistantChatChromeModel'
import { singleChatDeleteLabel } from '../app/objectRemove'
import { useChatDelete } from '../app/contexts/ChatRuntimeContextHooks'
import { isObjectKind } from '../domain/objectKindConfig'
import { boundHookIfDeclared, type KindActions } from '../app/kindHooks/kindHooks'
import { copyObjectLink } from '../app/appShellMiscHelpers'
import { objectKindHasContextAction } from '../domain/ruleAdapters'
import { objectSchemas } from '../domain/objectSchemas'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { useReadModel } from '../app/readModel/useReadModel'
import { useReadModelView } from '../app/readModel/useReadModelView'
import { useLocalDateKey } from '../app/useLocalDateKey'
import { objectRecordForIdFromReadModel } from '../app/readModelListRows'
import { ActionMenu } from './ActionMenu'
import type { ActionRegistry } from '../app/actions/actionRegistry'
import { runPanelAction } from '../app/panelLifecycle'

export interface WorkspaceOverlayMenusDeps {
  workspaceReady: boolean
  vaultPath: string
  objectContextMenu: ObjectContextMenuState
  setObjectContextMenu: (value: null) => void
  objectChatMenu: ObjectChatMenuState
  setObjectChatMenu: (value: null) => void
  idPopover: IdPopoverState
  setIdPopover: Dispatch<SetStateAction<IdPopoverState>>
  objectBulkDeleteAction: (targets: Array<{ kind: ObjectKind; id: string; title: string; saved?: boolean }>) => { saved: boolean; onDelete: (skipConfirm?: boolean) => void | Promise<void>; onDeleteSeries?: () => void | Promise<void> }
  objectPinAction: (kind: ObjectKind, id: string, fallback?: { pinned?: boolean; saved?: boolean }) => { pinned: boolean; saved: boolean; onToggle: () => void }
  setObjectPinned: (kind: ObjectKind, id: string, pinned: boolean) => void
  objectArchiveAction: (kind: ObjectKind, id: string, fallback?: { archived?: boolean; saved?: boolean }) => { archived: boolean; saved: boolean; onToggle: () => void }
  setObjectArchived: (kind: ObjectKind, id: string, archived: boolean) => void
  snoozeTasksToTomorrow: (ids: string[]) => void
  /** The loaded task of an id (a task not loaded is read from the read model by id). */
  getTaskRecord: (id: string) => { dueDate?: string; status?: string; urgent?: boolean; recurrence?: string; recurrenceSourceId?: string } | undefined
  markTaskUrgent: (id: string) => void
  navActions: ActionRegistry
  copyText: (text: string) => void | Promise<void>
  kindActions: KindActions
  /** Create a flashcard from selected body text (front pre-filled, opens the card panel). */
  cardCreateFromCapture: (payload: { front: string; back?: string; sourceId?: string }, options?: { open?: boolean }) => Promise<unknown>
}

async function deleteContextMenuTargets(args: {
  label: string
  selectionCount: number
  savedChatTargets: Array<{ id: string; title: string }>
  objectTargets: ReadonlyArray<{ kind: ObjectKind; id: string; title: string }>
  objectDelete: { onDelete: (skipConfirm?: boolean) => void | Promise<void> }
  chatDelete: ChatDeleteApi | null | undefined
  navActions: ActionRegistry
}) {
  const { label, selectionCount, savedChatTargets, objectTargets, objectDelete, chatDelete, navActions } = args
  // Objects alone keep their own confirm. One saved chat keeps the chat delete confirm (PV6).
  if (objectTargets.length > 0 && savedChatTargets.length === 0) {
    await objectDelete.onDelete()
    return
  }
  if (savedChatTargets.length === 0) return
  // Chats, with any objects selected beside them: one check and one delete operation over the saved ones.
  // An unsaved chat in the selection is left out, and the label counts what is deleted.
  const count = savedChatTargets.length + objectTargets.length
  const deleteLabel = objectTargets.length === 0 && selectionCount === 1 ? label : `${count} items`
  const deleted = await chatDelete?.confirmAndDelete(savedChatTargets.map((target) => target.id), deleteLabel, objectTargets) ?? []
  for (const id of deleted) runPanelAction(navActions, 'panel.close', `chat:${id}`)
}

/** A pin or archive of a saved chat: a failure (another device's chat, a write error) reaches the person (F1). */
function setChatFlag(chatId: string, write: Promise<unknown>) {
  write.catch((error: unknown) => publishAppNotice(chatSaveFailedNotice(chatId, 'changes', error)))
}

export function WorkspaceOverlayMenus({ deps }: { deps: WorkspaceOverlayMenusDeps }): ReactNode {
  const {
    workspaceReady, vaultPath, objectContextMenu, setObjectContextMenu, objectChatMenu, setObjectChatMenu,
    idPopover, setIdPopover,
    objectBulkDeleteAction, objectPinAction, setObjectPinned, objectArchiveAction, setObjectArchived, snoozeTasksToTomorrow, getTaskRecord: loadedTaskRecord, markTaskUrgent,
    navActions, copyText, kindActions,
    cardCreateFromCapture,
  } = deps
  const { openObjectChatMenuAt, openObjectKindPanel } = shellCallbacks(navActions)
  const openPersonPanel = (personId: string) => openObjectKindPanel('person', personId)
  // A targeted task's done / urgent state: the loaded task, else its one read-model row (READ-1).
  const readModel = useReadModelView()
  const primaryVaultId = useReadModel().primaryScope
  const chatDelete = useChatDelete()
  const { previewRowPeopleOpenable } = usePlatformUiPolicy()
  const today = useLocalDateKey()
  const getTaskRecord = (id: string) => loadedTaskRecord(id) ?? objectRecordForIdFromReadModel(readModel, { kind: 'task', id, today }) ?? undefined
  const objectContextMenuPresence = useMotionPresenceValue(objectContextMenu)
  const objectChatMenuPresence = useMotionPresenceValue(objectChatMenu)
  const idPopoverPresence = useMotionPresenceValue(idPopover)

  const renderObjectContextMenu = () => {
    const menu = objectContextMenuPresence.present
    if (!menu) return null
    const targets = menu.targets?.length ? menu.targets : [{
      kind: menu.kind,
      id: menu.id,
      title: menu.title,
      saved: menu.saved,
      pinned: menu.pinned,
      archived: menu.archived,
      onGo: menu.onGo,
      onOpenWithMode: menu.onOpenWithMode,
    }]
    const objectTargets = targets.filter((target): target is typeof target & { kind: Exclude<DockListItemKind, 'chat'> } => isObjectKind(target.kind))
    const chatTargets = targets.filter((target) => target.kind === 'chat')
    const allTargetsAreChats = targets.length > 0 && chatTargets.length === targets.length
    const savedChatTargets = chatTargets.filter((target) => target.saved)
    const objectDelete = objectBulkDeleteAction(objectTargets)
    const deleteSaved = objectTargets.length > 0 ? objectDelete.saved : chatTargets.every((target) => target.saved === true)
    const objectSaved = allTargetsAreChats
      ? chatTargets.every((target) => target.saved === true)
      : objectTargets.every((target) => target.saved === true || objectDelete.saved)
    const pinState = targets.map((target) => (
      isObjectKind(target.kind)
        ? objectPinAction(target.kind, target.id, { pinned: target.pinned, saved: target.saved })
        : { pinned: target.pinned === true, saved: target.saved === true }
    ))
    const pinSaved = pinState.every((pin) => pin.saved)
    const allPinned = pinState.length > 0 && pinState.every((pin) => pin.pinned)
    const archiveState = targets.map((target) => (
      isObjectKind(target.kind)
        ? objectArchiveAction(target.kind, target.id, { archived: target.archived, saved: target.saved })
        : { archived: target.archived === true, saved: target.saved === true }
    ))
    const archiveSaved = archiveState.every((archive) => archive.saved)
    const allArchived = archiveState.length > 0 && archiveState.every((archive) => archive.archived)
    // KIND-2: which kinds snooze, mark done or merge is object-actions.yaml's (their context menus).
    const allTargetsSnooze = targets.length > 0 && targets.every((target) => isObjectKind(target.kind) && objectKindHasContextAction(target.kind, 'snoozeTomorrow'))
    const taskTargets = targets.filter((target) => isObjectKind(target.kind) && objectKindHasContextAction(target.kind, 'urgent'))
    const taskTargetIds = allTargetsSnooze ? taskTargets.map((target) => target.id) : []
    const single = targets.length === 1 ? targets.at(0) : undefined
    const onlyTask = taskTargets.length === 1 ? taskTargets.at(0) : undefined
    const firstTask = targets.length === 1 && onlyTask ? getTaskRecord(onlyTask.id) : undefined
    const allTasksDone = taskTargets.length > 0 && taskTargets.every((target) => getTaskRecord(target.id)?.status === 'done')
    const allTasksUrgent = taskTargets.length > 0 && taskTargets.every((target) => getTaskRecord(target.id)?.urgent === true)
    const taskTargetsSaved = allTargetsSnooze && targets.every((target) => target.saved === true || Boolean(getTaskRecord(target.id)))
    const snoozeHidden = !allTargetsSnooze
    const mergeKind = objectTargets.at(0)?.kind
    const mergeObjects = mergeKind && objectKindHasContextAction(mergeKind, 'merge') ? boundHookIfDeclared(kindActions, mergeKind, 'mergeObjects') : undefined
    const canMerge = Boolean(mergeObjects) && objectTargets.length >= 2 && objectTargets.length === targets.length && objectTargets.every((target) => target.kind === mergeKind)
    const disabled = !workspaceReady || !deleteSaved
    const title = !deleteSaved ? 'Save before deleting.' : undefined
    const isBulk = targets.length > 1
    const lockedChats = chatTargets.flatMap((target) => {
      const deviceName = target.saved ? chatLockReason({ startedOnDeviceId: target.startedOnDeviceId, startedOnDeviceName: target.startedOnDeviceName }) : null
      return deviceName === null ? [] : [deviceName]
    })
    const chatLock = lockedChats.length > 0 ? { count: lockedChats.length, deviceName: lockedChats[0] ?? '' } : null
    const archiveLockReason = targets.map((target) => objectFlagChangeLockReason(target, 'archived', true)).find(Boolean) ?? ''
    return (
      <ObjectContextMenu
        x={menu.x}
        y={menu.y}
        kind={single?.kind}
        kinds={isBulk ? targets.map((target) => target.kind) : undefined}
        source={menu.source}
        isBulk={isBulk}
        motionState={objectContextMenuPresence.state}
        workspaceReady={workspaceReady}
        objectSaved={objectSaved || taskTargetsSaved}
        pinSaved={pinSaved}
        allPinned={allPinned}
        archiveSaved={archiveSaved}
        allArchived={allArchived}
        archiveDisabled={!workspaceReady || !archiveSaved || Boolean(archiveLockReason)}
        archiveTooltip={archiveLockReason || (!archiveSaved ? 'Save before archiving.' : undefined)}
        chatLock={chatLock}
        deleteDisabled={disabled}
        deleteTooltip={title}
        snoozeDisabled={!allTargetsSnooze || !taskTargetsSaved}
        snoozeTooltip={!allTargetsSnooze ? 'Snooze is only available for tasks.' : !taskTargetsSaved ? 'Save before snoozing.' : undefined}
        snoozeHidden={snoozeHidden}
        taskDone={isBulk ? allTasksDone : firstTask?.status === 'done'}
        taskUrgent={isBulk ? allTasksUrgent : firstTask?.urgent === true}
        canEditInline={Boolean(single?.onEditInline)}
        mergeEnabled={canMerge}
        inSeries={!isBulk && Boolean(firstTask?.recurrenceSourceId || firstTask?.recurrence)}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onEditInline={() => {
          setObjectContextMenu(null)
          single?.onEditInline?.()
        }}
        onOpen={() => {
          setObjectContextMenu(null)
          for (const target of targets) target.onGo()
        }}
        onCopyLink={() => {
          if (!single) return
          setObjectContextMenu(null)
          void copyObjectLink(single.id, menu.vaultId ?? primaryVaultId)
        }}
        people={!isBulk ? menu.people : undefined}
        moves={!isBulk ? menu.moves : undefined}
        pillActions={!isBulk ? menu.pillActions : undefined}
        onMoved={() => setObjectContextMenu(null)}
        onOpenPerson={previewRowPeopleOpenable ? (personId) => {
          setObjectContextMenu(null)
          openPersonPanel(personId)
        } : undefined}
        onOpenWithMode={!isBulk && single ? (mode) => {
          setObjectContextMenu(null)
          single.onOpenWithMode?.(mode)
        } : undefined}
        onMarkDone={() => {
          setObjectContextMenu(null)
          for (const target of taskTargets) void runObjectAction(navActions, 'object.task-done', objectActionTarget('task', target.id, menu.vaultId ?? primaryVaultId))
        }}
        onMarkUrgent={() => {
          setObjectContextMenu(null)
          for (const target of taskTargets) markTaskUrgent(target.id)
        }}
        onTogglePinned={() => {
          setObjectContextMenu(null)
          for (const target of targets) {
            if (target.kind === 'chat') {
              if (target.saved) setChatFlag(target.id, setVaultChatPinned(vaultPath, target.id, !allPinned))
            } else if (isObjectKind(target.kind)) {
              setObjectPinned(target.kind, target.id, !allPinned)
            }
          }
        }}
        onToggleArchived={() => {
          setObjectContextMenu(null)
          for (const target of targets) {
            if (target.kind === 'chat') {
              if (target.saved) setChatFlag(target.id, setVaultChatArchived(vaultPath, target.id, !allArchived))
            } else if (isObjectKind(target.kind)) {
              setObjectArchived(target.kind, target.id, !allArchived)
            }
          }
        }}
        onSnoozeTomorrow={() => {
          setObjectContextMenu(null)
          snoozeTasksToTomorrow(taskTargetIds)
        }}
        onChat={() => {
          if (!single) return
          setObjectContextMenu(null)
          void openObjectChatMenuAt(single.kind, single.id, single.title, menu.x, menu.y, '', menu.ownerPanelId)
        }}
        onMerge={canMerge && mergeObjects ? () => {
          setObjectContextMenu(null)
          void mergeObjects(objectTargets.map((target) => target.id))
        } : undefined}
        onDeleteSeries={() => {
          setObjectContextMenu(null)
          void objectDelete.onDeleteSeries?.()
        }}
        onDelete={() => {
          setObjectContextMenu(null)
          const label = allTargetsAreChats && targets.length === 1
            ? singleChatDeleteLabel(chatTabTitleText(single?.title ?? ''))
            : `${targets.length} items`
          void deleteContextMenuTargets({
            label,
            selectionCount: targets.length,
            savedChatTargets,
            objectTargets,
            objectDelete,
            chatDelete,
            navActions,
          })
        }}
      />
    )
  }

  const renderObjectChatMenu = () => {
    const target = objectChatMenuPresence.present
    if (!target) return null
    const choose = (chatId?: string) => {
      setObjectChatMenu(null)
      openChatWithContextAction(navActions, { kind: target.kind, id: target.id, chatId, contextText: target.contextText })
    }
    return (
      <ActionMenu
        className="chat-context-menu"
        anchorRect={anchoredPointRect(target.x, target.y)}
        placement="bottom-start"
        offset={0}
        motionState={objectChatMenuPresence.state}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {target.contextText?.trim() && cardsFromSelection(target.kind) ? (
          <MenuItem
            disabled={!workspaceReady}
            onClick={() => {
              const front = target.contextText?.trim() ?? ''
              setObjectChatMenu(null)
              void cardCreateFromCapture({ front, sourceId: target.id }, { open: true })
            }}
          >
            Add flashcard
          </MenuItem>
        ) : null}
        <MenuItem disabled={!workspaceReady} onClick={() => choose()}>
          New chat
        </MenuItem>
        {target.loading ? <MenuItem disabled>Loading chats…</MenuItem> : null}
        {!target.loading && target.chats.length === 0 ? <MenuItem disabled>No recent chats</MenuItem> : null}
        {target.chats.map((chat) => (
          <MenuItem key={chat.remoteId} disabled={!workspaceReady} onClick={() => choose(chat.remoteId)}>
            {chat.title}
          </MenuItem>
        ))}
      </ActionMenu>
    )
  }

  const renderIdPopover = () => {
    const popover = idPopoverPresence.present
    if (!popover) return null
    return (
      <AnchoredPopover
        className="id-popover"
        role="dialog"
        aria-label={`${popover.label} ID`}
        anchorRect={anchoredPointRect(popover.x, popover.y)}
        placement="bottom-start"
        offset={0}
        maxWidth={420}
        motionState={idPopoverPresence.state}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <code data-tooltip={popover.value}>{popover.value}</code>
        <button
          type="button"
          className="button-base button-icon-inline field-inline-icon-button hover-action-layer hover-action-layer-static id-popover-copy-button"
          aria-label="Copy ID"
          data-tooltip={`Copy ${popover.label.toLowerCase()} ID`}
          onClick={() => {
            const value = popover.value
            setIdPopover(null)
            void copyText(value)
          }}
        >
          <Copy size={13} />
        </button>
      </AnchoredPopover>
    )
  }

  return (
    <Fragment>
      {renderObjectContextMenu()}
      {renderObjectChatMenu()}
      {renderIdPopover()}
    </Fragment>
  )
}

export function OpenPanelMenu({
  menu,
  onClose,
  onChoose,
}: {
  menu: OpenPanelMenuState
  onClose: () => void
  onChoose: (option: { mode?: WorkspaceOpenMode; action?: () => void }) => void
}): ReactNode {
  const menuPresence = useMotionPresenceValue(menu)
  const activeMenu = menuPresence.present
  if (!activeMenu) return null
  const options = activeMenu.options ?? [
    { label: 'Open in New Group', mode: 'new-group-asked' as const },
    { label: 'Open in Same Group', mode: 'same-group' as const },
    { label: 'Replace Current Tab', mode: 'replace-current' as const },
  ]
  return (
    <div className="open-panel-menu-layer" role="presentation" onClick={onClose}>
      <ActionMenu
        className="open-panel-menu"
        anchorRect={anchoredPointRect(activeMenu.x, activeMenu.y + 8)}
        placement="bottom-start"
        offset={0}
        aria-label={`Open ${activeMenu.label}`}
        motionState={menuPresence.state}
        onDismiss={onClose}
        dismissOnOutsidePointer={false}
        onClick={(event) => event.stopPropagation()}
      >
        {options.map((option) => (
          <MenuItem key={option.label} disabled={option.disabled} onClick={() => onChoose(option)}>
            {option.label}
          </MenuItem>
        ))}
      </ActionMenu>
    </div>
  )
}

/** A card can be made from selected text of the kind's objects (descriptor `[cards] fromSelection`; KIND-2). */
function cardsFromSelection(kind: string): boolean {
  return isObjectKind(kind) && objectSchemas[kind].cardsFromSelection === true
}
