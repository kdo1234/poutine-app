import type { AppNoticeInput } from '../../domain/appNotices'
import { confirmDestructiveAction } from '../../platform/confirmDestructive'
import type { ConfirmDestructiveOptions } from '../../platform/platformApiTypes'
import { chatLockReason, loadVaultChatMetadata } from '../../services/chatVault'
import { chatDeleteConfirmation } from '../../services/remoteSyncConfig'
import { errorMessageOr } from '../../domain/errors'
import { logRuntimeError } from '../../services/logger'
import { publishAppNotice } from '../appNoticeStore'
import { pairedDeviceAnswer, type PairedDeviceAnswer } from '../pairedDeviceAnswer'
import { pairedDeviceStore } from '../syncAdapter'
import { chatOwnedRecords, type DeleteGatePorts, type DeleteTarget } from '../deleteGate'
import { runDeleteFlow, type DeleteFlowDeps } from '../deleteFlow'
import type { DeleteSetMember, RunDeleteSet } from '../deleteOperationRunner'

/**
 * The one owner of deleting saved chats (D5; the gate `chat-delete-owner`). A chat owns the
 * sources it created (source records whose `chatId` is the chat): the one delete check
 * (`checkDelete`) puts them in the set with their chat, and the whole set is one delete
 * operation, so one Undo brings the chat and its sources back, after a restart too. A source
 * that another object references is not in the set: it stays and only loses its `chatId`
 * (`releaseChatOwned`, run once the chat is deleted).
 */

type ChatDeletePermission = { allowed: true; confirmed: boolean } | { allowed: false; message: string }

/** Another device's chat can go only when the paired list loaded and doesn't hold its device, after a confirm naming it. */
async function chatDeletePermission(
  deps: {
    lockReason: (chatId: string) => Promise<{ deviceId: string; deviceName: string } | null>
    pairedDevices: () => Promise<PairedDeviceAnswer>
    confirm: (options: ConfirmDestructiveOptions) => Promise<boolean>
  },
  chatId: string,
): Promise<ChatDeletePermission> {
  const locked = await deps.lockReason(chatId)
  if (!locked) return { allowed: true, confirmed: false }
  const paired = await deps.pairedDevices()
  if (!paired.known) return { allowed: false, message: "Can't check your paired devices right now." }
  if (paired.deviceIds.has(locked.deviceId)) return { allowed: false, message: `This chat was started on ${locked.deviceName}. Only ${locked.deviceName} can delete it.` }
  const yes = await deps.confirm({
    title: `Delete chat from ${locked.deviceName}`,
    message: `This chat was started on ${locked.deviceName}, which isn't one of your paired devices. Delete it anyway?`,
    confirmTitle: 'Delete',
    cancelTitle: 'Cancel',
  })
  return yes ? { allowed: true, confirmed: true } : { allowed: false, message: '' }
}

export interface ChatDeleteDeps {
  vaultPath: string
  /** The ports of the one delete check (`checkDelete`): a chat a note links to isn't deleted. */
  gatePorts: () => DeleteGatePorts
  /** The one delete operation over the check's set. */
  runDeleteSet: RunDeleteSet
  /** The blocked dialog's "Archive instead". */
  archiveTargets: (targets: readonly DeleteTarget[]) => Promise<void>
  /** The blocked dialog's linker button. */
  openObject: (kind: string, id: string) => void
  /** Clears the `chatId` of a record that outlived its deleted chat because something else references it. */
  releaseChatOwned: (id: string) => Promise<void>
}

export interface ChatDeleteApi {
  /** Confirms and deletes the saved chats, and `objects` selected with them, as one operation; resolves with the chat ids it deleted. */
  confirmAndDelete(chatIds: readonly string[], label: string, objects?: readonly DeleteSetMember[]): Promise<string[]>
  /** Deletes one chat its caller already confirmed (the thread list's delete). */
  deleteChat(chatId: string): Promise<boolean>
}

export interface ChatDeleteApiDeps extends ChatDeleteDeps {
  /** The base confirm for `label` (the Remote Sync history notice, PV6). */
  confirmationFor: (label: string) => Promise<{ title: string; message: string; confirmTitle: string; cancelTitle: string }>
  confirm: (options: ConfirmDestructiveOptions) => Promise<boolean>
  /** The device that started a chat this device doesn't own (its metadata file, READ-3); null for an own or absent chat. */
  lockReason: (chatId: string) => Promise<{ deviceId: string; deviceName: string } | null>
  /** The paired devices, unknown when the list didn't load. */
  pairedDevices: () => Promise<PairedDeviceAnswer>
  publishNotice: (notice: AppNoticeInput) => void
}

/** The chat delete every chat delete site calls (D5): the one delete flow over the chats and their objects. */
export function makeChatDeleteApi(deps: ChatDeleteApiDeps): ChatDeleteApi {
  const flowDeps: DeleteFlowDeps = {
    gatePorts: deps.gatePorts,
    confirmDelete: async (label) => deps.confirm(await deps.confirmationFor(label)),
    runDelete: deps.runDeleteSet,
    archiveTargets: deps.archiveTargets,
    openObject: deps.openObject,
    showMessage: (message) => deps.publishNotice({ key: 'chat-delete-blocked', noticeClass: 'operation', oneOff: true, title: 'Unable to delete', message }),
  }
  /** What the deleted chats owned and the delete left (it is referenced elsewhere) stays, with no chat. Best effort: a failure leaves a dangling `chatId`, never an undone delete. */
  async function releaseSurvivors(chatIds: readonly string[]) {
    try {
      for (const record of await chatOwnedRecords(deps.gatePorts(), chatIds)) await deps.releaseChatOwned(record.id)
    } catch (error) {
      logRuntimeError('chat.release_owned_failed', error)
    }
  }
  async function deleteChats(chatIds: readonly string[], label: string, confirmFirst: boolean, objects: readonly DeleteSetMember[] = []): Promise<string[]> {
    if (chatIds.length === 0) return []
    // A chat's title comes from its file (`titledDeleteSet`).
    // Each chat is asked before any is deleted; one refusal refuses all.
    let confirmed = false
    for (const id of chatIds) {
      let permission: ChatDeletePermission
      try {
        permission = await chatDeletePermission(deps, id)
      } catch (error) {
        permission = { allowed: false, message: errorMessageOr(error, "Can't read this chat.") }
      }
      if (!permission.allowed) {
        if (permission.message) flowDeps.showMessage(permission.message)
        return []
      }
      confirmed ||= permission.confirmed
    }
    const targets: DeleteSetMember[] = [...chatIds.map((id) => ({ kind: 'chat', id, title: '' })), ...objects]
    const outcome = await runDeleteFlow(flowDeps, targets, label, { confirm: confirmFirst && !confirmed })
    if (outcome !== 'deleted') return []
    await releaseSurvivors(chatIds)
    return [...chatIds]
  }
  return {
    confirmAndDelete: (chatIds, label, objects) => deleteChats(chatIds, label, true, objects),
    deleteChat: async (chatId) => (await deleteChats([chatId], 'chat', false)).length > 0,
  }
}

/** The app's chat delete: the platform confirm with the Remote Sync notice (PV6), notices through the notify owner (UI-4). */
export function appChatDeleteApi(deps: ChatDeleteDeps): ChatDeleteApi {
  return makeChatDeleteApi({
    ...deps,
    confirmationFor: (label) => chatDeleteConfirmation(label, deps.vaultPath),
    confirm: confirmDestructiveAction,
    lockReason: async (chatId) => {
      const chat = await loadVaultChatMetadata(deps.vaultPath, chatId)
      const deviceName = chat ? chatLockReason(chat) : null
      return chat && deviceName !== null ? { deviceId: chat.startedOnDeviceId ?? '', deviceName } : null
    },
    pairedDevices: () => {
      const list = pairedDeviceStore().list
      return list ? pairedDeviceAnswer(list) : Promise.resolve({ known: false as const })
    },
    publishNotice: (notice) => void publishAppNotice(notice),
  })
}
