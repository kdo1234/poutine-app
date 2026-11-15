import { errorMessage } from '../domain/errors'
import { countLabelWithZero } from '../domain/listCounts'
import { closedDeleteSet } from '../domain/deleteSelection'
import type { DeleteBlockingRef } from '../services/readModel/objectRefs'

/**
 * The one check behind the delete rule (plan 59): you can't delete something that has links to it.
 * It runs when the person acts, never from cached state: it first saves what is pending and waits
 * for the index, so a link made a moment ago can't be missed (READ-2: anything it can't confirm is
 * "unknown", and unknown never deletes).
 */
export type DeleteTarget = { kind: string; id: string }

/** What the linker's file says (READ-3: the index row only says where to look). */
export type LinkerFile =
  | { status: 'present'; title: string; archived: boolean; chatId?: string }
  | { status: 'absent' }
  | { status: 'unreadable' }

type DeleteLinker = { kind: string; id: string; title: string; archived: boolean; linksTo: string[]; unreadable: boolean }

/** A holder that is no object in the vault: device settings (the current user), a tracker's project link, the Inbox rule. */
export type DeleteHolder = { id: string; reason: string }

export type DeleteGatePorts = {
  /** Starts and awaits every pending save, drafts included, and drains the write queue (`saveAll`, then `writeCoordinator.flush`). */
  settleWrites: () => Promise<void>
  /** `awaitDeviceIndexWrites(root)`: false when the index can't confirm it holds them. */
  indexCaughtUp: () => Promise<boolean>
  /** `reader.query('deleteBlockingRefs', { ids })`. Throws when the read model can't answer. */
  blockingRefs: (ids: readonly string[]) => Promise<DeleteBlockingRef[]>
  readLinker: (kind: string, id: string) => Promise<LinkerFile>
  /** Holders outside `object_refs`, for the ids being deleted. */
  otherHolders: (targets: readonly DeleteTarget[]) => Promise<DeleteHolder[]>
  /** Other ids that read as this object: a person's `mergedIds`. */
  aliasIds?: (target: DeleteTarget) => Promise<readonly string[]>
}

export type DeleteCheck =
  /** The index or a file couldn't say. Nothing may be deleted: "try again once the vault finishes indexing". */
  | { status: 'unknown'; reason: string }
  /** `set`: the targets plus the attachments that go with their chats. */
  | { status: 'clear'; set: DeleteTarget[] }
  | { status: 'blocked'; set: DeleteTarget[]; linkers: DeleteLinker[]; holders: DeleteHolder[]; message: string }

const targetKey = (target: DeleteTarget) => target.id

type ChatOwned = { kind: string; id: string; ownerChatId: string }

/** The records that name one of `chatIds` as their chat (a source's `chatId`; the record's file says so, READ-3). */
export async function chatOwnedRecords(ports: DeleteGatePorts, chatIds: readonly string[]): Promise<ChatOwned[]> {
  if (chatIds.length === 0) return []
  const owned: ChatOwned[] = []
  for (const ref of await ports.blockingRefs(chatIds)) {
    const file = await ports.readLinker(ref.fromKind, ref.fromId)
    if (file.status === 'unreadable') throw new Error(`Unable to read ${ref.fromId}.`)
    if (file.status === 'present' && file.chatId === ref.toId) owned.push({ kind: ref.fromKind, id: ref.fromId, ownerChatId: ref.toId })
  }
  return owned
}

/** Whether something outside `going` still links to `id` (D5): an index row whose file is gone doesn't count (READ-3). */
async function referencedElsewhere(ports: DeleteGatePorts, id: string, going: ReadonlySet<string>): Promise<boolean> {
  for (const ref of await ports.blockingRefs([id])) {
    if (ref.fromId === id || going.has(ref.fromId)) continue
    const file = await ports.readLinker(ref.fromKind, ref.fromId)
    if (file.status !== 'absent') return true
  }
  return false
}

/**
 * The records that go with the chats among `targets` (D5): the ones those chats own, unless another
 * object references them, which then keep existing and only lose their chat (see `chatOwnedRecords`).
 */
async function withChatAttachments(ports: DeleteGatePorts, targets: readonly DeleteTarget[]): Promise<{ members: Array<DeleteTarget & { ownerChatId?: string }>; kept: Set<string> }> {
  const set = new Map<string, DeleteTarget & { ownerChatId?: string }>(targets.map((target) => [targetKey(target), target]))
  const owned = await chatOwnedRecords(ports, targets.filter((target) => target.kind === 'chat').map((target) => target.id))
  const going = new Set([...set.keys(), ...owned.map((record) => record.id)])
  const kept = new Set<string>()
  for (const record of owned) {
    if (await referencedElsewhere(ports, record.id, going)) kept.add(record.id)
    else set.set(record.id, record)
  }
  // `kept` still links to its chat through its `chatId`; that link neither blocks the delete nor is offered to select.
  return { members: [...set.values()], kept }
}

async function aliasedIds(ports: DeleteGatePorts, targets: readonly DeleteTarget[]): Promise<{ ids: string[]; canonical: Map<string, string> }> {
  const canonical = new Map<string, string>()
  for (const target of targets) {
    canonical.set(target.id, target.id)
    for (const alias of await ports.aliasIds?.(target) ?? []) canonical.set(alias, target.id)
  }
  return { ids: [...canonical.keys()], canonical }
}

/** `Can't delete task "Pay rent": 2 notes and 1 archived task link to it.` */
function deleteBlockedMessage(label: string, linkers: readonly DeleteLinker[], holders: readonly DeleteHolder[]): string {
  const groups = new Map<string, number>()
  for (const linker of linkers) {
    const key = `${linker.archived ? 'archived ' : ''}${linker.kind}`
    groups.set(key, (groups.get(key) ?? 0) + 1)
  }
  const parts = [...groups].map(([noun, count]) => countLabelWithZero(count, noun))
  const sentence = parts.length === 0 ? '' : ` ${parts.join(', ').replace(/, ([^,]*)$/u, ' and $1')} ${linkers.length === 1 ? 'links' : 'link'} to it.`
  const held = holders.map((holder) => ` ${holder.reason}`).join('')
  return `Can't delete ${label}:${sentence}${held}`
}

/** Fails closed on anything unconfirmed. `label`: the delete dialog's wording, `task "Pay rent"`. */
export async function checkDelete(ports: DeleteGatePorts, targets: readonly DeleteTarget[], label: string): Promise<DeleteCheck> {
  try {
    await ports.settleWrites()
    if (!(await ports.indexCaughtUp())) return { status: 'unknown', reason: 'The vault is still indexing.' }
    // The result's set is plain targets: who owns an attachment matters only to the select-these-too dialog.
    const withOwned = await withChatAttachments(ports, targets)
    const set = withOwned.members.map(({ kind, id }) => ({ kind, id }))
    const inSet = new Set([...set.map(targetKey), ...withOwned.kept])
    const { ids, canonical } = await aliasedIds(ports, set)
    const byLinker = new Map<string, DeleteLinker>()
    for (const ref of await ports.blockingRefs(ids)) {
      // A link inside the set is ignored; a self link was never stored.
      if (inSet.has(ref.fromId)) continue
      const existing = byLinker.get(ref.fromId)
      const toId = canonical.get(ref.toId) ?? ref.toId
      if (existing) {
        if (!existing.linksTo.includes(toId)) existing.linksTo.push(toId)
        continue
      }
      const file = await ports.readLinker(ref.fromKind, ref.fromId)
      // An index row whose file is gone doesn't block (READ-3).
      if (file.status === 'absent') continue
      byLinker.set(ref.fromId, file.status === 'present'
        ? { kind: ref.fromKind, id: ref.fromId, title: file.title, archived: file.archived, linksTo: [toId], unreadable: false }
        // It may well hold the link: it blocks, and the message names the id, since no title can be read.
        : { kind: ref.fromKind, id: ref.fromId, title: ref.fromId, archived: false, linksTo: [toId], unreadable: true })
    }
    const holders = await ports.otherHolders(set)
    const linkers = [...byLinker.values()]
    if (linkers.length === 0 && holders.length === 0) return { status: 'clear', set }
    return { status: 'blocked', set, linkers, holders, message: deleteBlockedMessage(label, linkers, holders) }
  } catch (error) {
    return { status: 'unknown', reason: errorMessage(error) }
  }
}

/** "select these too" stops offering past this many objects. */
const selectTooCap = 2000

type SelectTooNode = DeleteTarget & {
  title: string
  archived: boolean
  undeletableReason?: string
  /** It goes with this gathered chat: no choice of its own in the dialog. */
  ownerChatId?: string
}

export type SelectTooGather =
  | { status: 'unknown'; reason: string }
  | { status: 'overCap'; cap: number }
  /** `nodes`: everything gathered, the start included. `linksTo`: the graph {@link closedDeleteSet} takes. */
  | { status: 'gathered'; nodes: Map<string, SelectTooNode>; linksTo: Map<string, Set<string>>; startIds: Set<string> }

/**
 * Follows counted links all the way in (a report's outgoing links never pull anything in), capped.
 * Starts with what {@link checkDelete} said about the same request, so it runs right after it with
 * no new settle: the dialog re-checks at commit.
 */
export async function gatherSelectToo(ports: DeleteGatePorts, start: readonly DeleteTarget[], cap = selectTooCap): Promise<SelectTooGather> {
  try {
    const nodes = new Map<string, SelectTooNode>()
    const linksTo = new Map<string, Set<string>>()
    const { members: startSet, kept } = await withChatAttachments(ports, start)
    const startIds = new Set(startSet.map(targetKey))
    for (const target of startSet) nodes.set(target.id, { ...target, title: target.id, archived: false })
    if (nodes.size > cap) return { status: 'overCap', cap }
    let frontier = [...nodes.values()]
    while (frontier.length > 0) {
      const { ids, canonical } = await aliasedIds(ports, frontier)
      const next: SelectTooNode[] = []
      for (const ref of await ports.blockingRefs(ids)) {
        if (kept.has(ref.fromId)) continue
        const toId = canonical.get(ref.toId) ?? ref.toId
        const seen = nodes.has(ref.fromId)
        if (!seen) {
          const file = await ports.readLinker(ref.fromKind, ref.fromId)
          if (file.status === 'absent') continue
          const node: SelectTooNode = file.status === 'present'
            ? { kind: ref.fromKind, id: ref.fromId, title: file.title, archived: file.archived, ...(file.chatId === ref.toId ? { ownerChatId: ref.toId } : {}) }
            : { kind: ref.fromKind, id: ref.fromId, title: ref.fromId, archived: false, undeletableReason: 'Its file can\'t be read.' }
          if (nodes.size + 1 > cap) return { status: 'overCap', cap }
          nodes.set(node.id, node)
          next.push(node)
        }
        const targets = linksTo.get(ref.fromId) ?? new Set<string>()
        targets.add(toId)
        linksTo.set(ref.fromId, targets)
      }
      frontier = next
    }
    // Everything gathered is checked against the holders outside the index; those can't be selected.
    for (const holder of await ports.otherHolders([...nodes.values()])) {
      const node = nodes.get(holder.id)
      if (node) node.undeletableReason = holder.reason
    }
    return { status: 'gathered', nodes, linksTo, startIds }
  } catch (error) {
    return { status: 'unknown', reason: errorMessage(error) }
  }
}

/** What the dialog shows for the current checkboxes: the ids that would go, by the fixed point. */
export function selectTooResult(gather: Extract<SelectTooGather, { status: 'gathered' }>, selected: ReadonlySet<string>): Set<string> {
  const undeletable = new Set([...gather.nodes.values()].filter((node) => node.undeletableReason).map((node) => node.id))
  const result = closedDeleteSet(selected, gather.linksTo, undeletable)
  // An attachment that was only going with its chat stays when the chat stays.
  for (const node of gather.nodes.values()) {
    if (node.ownerChatId && gather.nodes.has(node.ownerChatId) && !result.has(node.ownerChatId)) result.delete(node.id)
  }
  return result
}
