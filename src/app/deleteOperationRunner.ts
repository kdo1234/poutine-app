import { objectAssetRelativeDirs } from '../domain/objectAssetPaths'
import { isObjectKind } from '../domain/objectKindConfig'
import { vaultPathForObject } from '../domain/objectSchemas'
import { chatDeleteFiles, noteChatDeleted, withChatWriteLocks } from '../services/chatVault'
import type { DeleteGatePorts, DeleteTarget } from './deleteGate'
import { runDeleteOperation, type DeleteMemberInput, type DeleteOperationEntry, type DeleteOperationPorts } from './objectDeleteOperation'

export type DeleteOperationRunnerDeps = {
  vaultPath: string
  ports: DeleteOperationPorts
  /** Before the batch: the object leaves the window's state and an open editor can't save it back (APP-4). */
  markDeleting: (target: DeleteTarget) => void
  /** The batch failed: state and hints as they were. */
  unmarkDeleting: (target: DeleteTarget) => void
  /** The batch landed: draft, selection, panel. */
  afterDelete: (target: DeleteTarget) => void
  /** The one undo list. */
  recordEntry: (entry: DeleteOperationEntry) => void
  showFailed: (message: string) => void
}

export type DeleteSetMember = DeleteTarget & { title: string }

/** `runDeleteSet` bound to the app's deps. */
export type RunDeleteSet = (title: string, set: readonly DeleteSetMember[], options?: { agentRunId?: string }) => Promise<boolean>

const isChat = (target: DeleteTarget) => target.kind === 'chat'

function memberInput(target: DeleteSetMember): DeleteMemberInput {
  if (isChat(target)) return { kind: 'chat', id: target.id, title: target.title, files: chatDeleteFiles(target.id), assets: [] }
  if (!isObjectKind(target.kind)) throw new Error(`Unable to delete ${target.id}.`)
  return { kind: target.kind, id: target.id, title: target.title, files: [vaultPathForObject(target.kind, target.id)], assets: objectAssetRelativeDirs(target.kind, target.id) }
}

/** One delete operation over `set` (the check's `set`, attachments of its chats included). */
export async function runDeleteSet(deps: DeleteOperationRunnerDeps, title: string, set: readonly DeleteSetMember[], options: { agentRunId?: string } = {}): Promise<boolean> {
  const members = set.map(memberInput)
  for (const target of set) deps.markDeleting(target)
  const chatIds = set.filter(isChat).map((target) => target.id)
  const result = await withChatWriteLocks(deps.vaultPath, chatIds, () => runDeleteOperation(deps.ports, {
    title,
    members,
    ...(options.agentRunId ? { agentRunId: options.agentRunId } : {}),
  }))
  if (!result.ok) {
    for (const target of set) deps.unmarkDeleting(target)
    deps.showFailed(`Unable to delete ${title}: ${result.error}`)
    return false
  }
  for (const target of set) {
    if (isChat(target)) noteChatDeleted(deps.vaultPath, target.id)
    deps.afterDelete(target)
  }
  deps.recordEntry(result.entry)
  return true
}

/** The check's `set` with a title per member: the caller's own, else the one in the member's file, else its id. */
export async function titledDeleteSet(ports: Pick<DeleteGatePorts, 'readLinker'>, set: readonly DeleteTarget[], known: ReadonlyMap<string, string>): Promise<DeleteSetMember[]> {
  return Promise.all(set.map(async (member) => {
    const title = known.get(member.id)
    if (title) return { ...member, title }
    // best-effort: a title is wording for the undo toast; the delete never depends on it
    const file = await ports.readLinker(member.kind, member.id).catch(() => null)
    return { ...member, title: file?.status === 'present' && file.title ? file.title : member.id }
  }))
}
