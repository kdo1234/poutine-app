import { deleteUnknownMessage } from '../domain/deleteWording'
import { recurringChainRootId, seriesBeingDeleted } from '../domain/recurringTaskMaterialization'
import { trackPendingSave } from './pendingSaves'
import { askDeleteBlocked } from './deleteBlockedDialogStore'
import { titledDeleteSet, type DeleteSetMember } from './deleteOperationRunner'
import { checkDelete, gatherSelectToo, type DeleteGatePorts, type DeleteTarget } from './deleteGate'

export type DeleteOutcome = 'deleted' | 'cancelled' | 'blocked' | 'unknown' | 'failed'

export type DeleteFlowDeps = {
  gatePorts: () => DeleteGatePorts
  confirmDelete: (label: string) => Promise<boolean>
  /** One delete operation over the set: one job, one undo. */
  runDelete: (title: string, set: readonly DeleteSetMember[]) => Promise<boolean>
  /** Archives each start target: the dialog's "Archive instead". */
  archiveTargets: (targets: readonly DeleteTarget[]) => Promise<void>
  openObject: (kind: string, id: string) => void
  showMessage: (message: string) => void
}

/** The delete after the user's answer: the titles are read, then the one operation runs. Quit, a vault switch and a sync wait for it (an open dialog is not waited for). */
function commitDelete(deps: DeleteFlowDeps, label: string, readSet: () => Promise<readonly DeleteSetMember[]>): Promise<boolean> {
  return trackPendingSave((async () => deps.runDelete(label, await readSet()))())
}

const deleteSetLabel = (count: number) => `${count} items`

function titles(targets: readonly DeleteSetMember[]): ReadonlyMap<string, string> {
  return new Map(targets.map((target) => [target.id, target.title]))
}

/**
 * The one user delete: check, then the plain confirm or the blocked dialog, then one
 * operation. `confirm: false`: the caller already asked. The dialog's "select these too" is
 * checked again at commit, because links change while a dialog is open.
 */
export async function runDeleteFlow(deps: DeleteFlowDeps, targets: readonly DeleteSetMember[], label: string, options: { confirm?: boolean } = {}): Promise<DeleteOutcome> {
  const check = await checkDelete(deps.gatePorts(), targets, label)
  if (check.status === 'unknown') {
    deps.showMessage(deleteUnknownMessage)
    return 'unknown'
  }
  if (check.status === 'clear') {
    if (options.confirm !== false && !(await deps.confirmDelete(label))) return 'cancelled'
    return (await commitDelete(deps, label, () => titledDeleteSet(deps.gatePorts(), check.set, titles(targets)))) ? 'deleted' : 'failed'
  }
  const gather = await gatherSelectToo(deps.gatePorts(), targets)
  if (gather.status === 'unknown') {
    deps.showMessage(deleteUnknownMessage)
    return 'unknown'
  }
  if (gather.status === 'gathered') {
    // The gather knows the start only by id: the caller's titles, else the files', go on the dialog.
    const start = [...gather.startIds].flatMap((id) => gather.nodes.get(id) ?? [])
    for (const member of await titledDeleteSet(deps.gatePorts(), start, titles(targets))) {
      const node = gather.nodes.get(member.id)
      if (node) node.title = member.title
    }
  }
  const choice = await askDeleteBlocked({
    label,
    message: check.message,
    linkers: check.linkers,
    holders: check.holders,
    offer: gather.status === 'gathered' ? gather : null,
    overCap: gather.status === 'overCap',
  })
  if (choice.action === 'cancel') return 'cancelled'
  if (choice.action === 'archive') {
    await deps.archiveTargets(targets)
    return 'cancelled'
  }
  if (choice.action === 'open') {
    deps.openObject(choice.kind, choice.id)
    return 'cancelled'
  }
  if (gather.status !== 'gathered') return 'cancelled'
  const chosen: DeleteSetMember[] = []
  for (const id of choice.ids) {
    const node = gather.nodes.get(id)
    if (node) chosen.push({ kind: node.kind, id, title: node.title })
  }
  const chosenLabel = deleteSetLabel(chosen.length)
  const recheck = await checkDelete(deps.gatePorts(), chosen, chosenLabel)
  if (recheck.status === 'unknown') {
    deps.showMessage(deleteUnknownMessage)
    return 'unknown'
  }
  if (recheck.status === 'blocked') return runDeleteFlow(deps, chosen, chosenLabel, { confirm: false })
  return (await commitDelete(deps, chosenLabel, () => titledDeleteSet(deps.gatePorts(), recheck.set, titles(chosen)))) ? 'deleted' : 'failed'
}

/** The chain's members, or null when the index can't say. */
export type SeriesPorts = { chainMembers: (rootId: string) => Promise<readonly string[]> }

/**
 * An occurrence a tick made between the batch and now joins the delete as its own operation, with
 * no dialog (the user already chose the whole series). A failure is shown and keeps the rest.
 */
async function sweepLateOccurrences(deps: DeleteFlowDeps & SeriesPorts, rootId: string, label: string, done: ReadonlySet<string>): Promise<void> {
  try {
    const late = (await deps.chainMembers(rootId)).filter((id) => !done.has(id)).map((id) => ({ kind: 'task', id }))
    if (late.length === 0) return
    await commitDelete(deps, label, () => titledDeleteSet(deps.gatePorts(), late, new Map()))
  } catch {
    deps.showMessage(deleteUnknownMessage)
  }
}

export async function runDeleteSeriesFlow(deps: DeleteFlowDeps & SeriesPorts, task: { id: string; recurrenceSourceId?: string; title: string }): Promise<DeleteOutcome> {
  const rootId = recurringChainRootId(task)
  let targets: DeleteTarget[]
  try {
    // The chain's members, root first, done and archived included.
    targets = (await deps.chainMembers(rootId)).map((id) => ({ kind: 'task', id }))
  } catch {
    // The index can't say (READ-2): refuse and tell the user.
    deps.showMessage(deleteUnknownMessage)
    return 'unknown'
  }
  const label = `the series "${task.title}" (${targets.length})`
  seriesBeingDeleted.add(rootId)
  try {
    const titled = targets.map((target) => ({ ...target, title: target.id === task.id ? task.title : '' }))
    const outcome = await runDeleteFlow(deps, titled, label)
    if (outcome === 'deleted') await sweepLateOccurrences(deps, rootId, label, new Set(targets.map((target) => target.id)))
    return outcome
  } finally {
    seriesBeingDeleted.delete(rootId)
  }
}
