import { lazyModule } from '../domain/lazyModule'
import { sameVaultRoot } from '../domain/vaultEventRouting'
import { serialByKey } from '../domain/keyedSerial'
import type { DeadTaskLink } from '../domain/appNotices'
import type { NoteRecord, ReportRecord, TaskRecord } from '../domain/types'
import type { ReadModelFieldTransition } from '../services/readModel/client/types'
import { objectSchemas } from '../domain/objectSchemas'
import { createRoutineRunLease, type RoutineRunLease } from '../services/routineRunLease'
import { errorMessage } from '../domain/errors.ts'
import { evictToSize } from '../domain/boundedCache'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { nowDate } from '../domain/dateKeys'

/**
 * Task → note projection for notes (and reports) that are not open. When a task's status
 * changes (the device index's batch says so), every body that links it (read-model
 * `object_refs`, no vault scan) gets its checkbox re-projected from the task status — the
 * task wins — and is saved through the object-mutation coordinator. Open notes are skipped:
 * their panel (useNoteCheckboxTaskMirror) owns projection while it has the
 * body in an editor, and claims the note for as long as it is mounted. A claim
 * is keyed by vault and note id (APP-2): an open note never stops the projection
 * into a note of the same id in another vault.
 *
 * Note → task (TIN1) is owned here too, at note-index time: the device index reports a
 * note's (or a report's) previous and new body with each write batch, and every linked
 * checkbox that flipped — in the editor, in another app, by a sync merge or an agent —
 * patches its task once through the object-mutation coordinator (`reconcileNoteCheckboxTicks`).
 * Every window of a vault receives the same batch: one of them, the holder of the vault's
 * `note-checkbox-ticks` run lease, reacts to it (`createNoteCheckboxReconciler`, S27), so two
 * windows never race to save the same tick.
 */

/** A body whose linked checkboxes are reconciled with their tasks: every kind with `[links] bodyBacklinks`. */
export type CheckboxBodyKind = 'note' | 'report'
export type CheckboxBodyRecord = NoteRecord | ReportRecord

function isCheckboxBodyKind(kind: string): kind is CheckboxBodyKind {
  return kind === 'note' || kind === 'report'
}

function isCheckboxBodyTransition(transition: ReadModelFieldTransition): transition is ReadModelFieldTransition & { kind: CheckboxBodyKind } {
  if (!isCheckboxBodyKind(transition.kind)) return false
  const schema = objectSchemas[transition.kind]
  return schema.bodyBacklinks === true && schema.bodyField === transition.field
}

/** Applies a body rewrite to a note an open panel holds in its editor. */
/** `mechanical`: the rewrite is a projection from another object, not a user edit, so the note keeps its updatedAt. */
export type BodyWriteIntent = 'mechanical'
export type NoteBodyRewriter = (rewrite: (body: string) => string, intent?: BodyWriteIntent) => void

const claims = new Map<string, number>()
const claimRewriters = new Map<string, Set<NoteBodyRewriter>>()

function claimKey(vaultPath: string, noteId: string) {
  return `${trimTrailingSlashes(vaultPath)}\u0000${noteId}`
}

/**
 * Marks a note of the vault at `vaultPath` as projected by an open panel; returns the release
 * function. `rewriter`: how a rewrite of the note's body (Make plain checkbox) reaches the
 * panel's editor while it holds the note.
 */
export function claimNoteCheckboxProjection(vaultPath: string, noteId: string, rewriter?: NoteBodyRewriter): () => void {
  const key = claimKey(vaultPath, noteId)
  claims.set(key, (claims.get(key) ?? 0) + 1)
  if (rewriter) claimRewriters.set(key, new Set([...claimRewriters.get(key) ?? [], rewriter]))
  let released = false
  return () => {
    if (released) return
    released = true
    const next = (claims.get(key) ?? 1) - 1
    if (next <= 0) claims.delete(key)
    else claims.set(key, next)
    if (rewriter) claimRewriters.get(key)?.delete(rewriter)
    if (claimRewriters.get(key)?.size === 0) claimRewriters.delete(key)
  }
}

export function isNoteCheckboxProjectionClaimed(vaultPath: string, noteId: string) {
  return (claims.get(claimKey(vaultPath, noteId)) ?? 0) > 0
}

export type NoteCheckboxProjectionDeps = {
  /** The vault the projection writes (its open notes' claims). */
  vaultPath: string
  /** The read model's body links to the task (rejects when the read fails). */
  linksTo: (taskId: string) => Promise<ReadonlyArray<{ fromKind: string; fromId: string }>>
  /** A note or report as its file holds it (null: gone). */
  loadBody: (kind: CheckboxBodyKind, id: string) => Promise<CheckboxBodyRecord | null>
  saveBody: (kind: CheckboxBodyKind, previous: CheckboxBodyRecord, next: CheckboxBodyRecord) => Promise<void>
  /** This window deleted the note: do not write it back (APP-4). */
  deletedLocally?: (noteId: string) => boolean
  onError?: (message: string) => void
  /** The full task from its file (null: it was deleted). Absent: no note → task reconciliation. */
  loadTask?: (taskId: string) => Promise<TaskRecord | null>
  /** Saves a task's status patch through the object-mutation coordinator. */
  saveTask?: (previous: TaskRecord, next: TaskRecord) => Promise<void>
  /** The vault's current user (a task moved to open may become theirs). */
  currentUserId?: string
  /** A linked checkbox was ticked, but its task is gone: say so, never silently (TIN5). */
  onDeadTaskLink?: (link: DeadTaskLink) => void
}

// The markdown checklist parser (mdast/micromark) loads on the first projection,
// not at startup: this module sits on the app shell's eager save path.
// A rejected load is dropped so the next projection tries again.
const loadNoteCheckboxTasks = lazyModule(() => import('../domain/noteCheckboxTasks'))

// One projection at a time per note, so back-to-back task saves never race
// each other's read-modify-write of the same note.
const noteQueues = serialByKey()

function enqueue<T>(noteId: string, run: () => Promise<T>): Promise<T> {
  return noteQueues.run(noteId, run)
}

/**
 * Re-projects `task`'s status into the closed notes and reports that link it (every
 * `bodyBacklinks` kind: a report's tick reaches its task, so the task reaches the report's
 * checkbox too); resolves to the ids of rewritten bodies.
 */
async function projectRewriteIntoClosedBodies(
  taskId: string,
  deps: NoteCheckboxProjectionDeps,
  rewrite: (body: string) => { body: string; changed: boolean } | Promise<{ body: string; changed: boolean }>,
): Promise<string[]> {
  let bodies: Array<{ kind: CheckboxBodyKind; id: string }>
  try {
    const links = (await deps.linksTo(taskId)).filter((link): link is { fromKind: CheckboxBodyKind; fromId: string } => isCheckboxBodyKind(link.fromKind))
    bodies = [...new Map(links.map((link) => [link.fromId, { kind: link.fromKind, id: link.fromId }])).values()]
  } catch (error) {
    deps.onError?.(`Unable to find notes linking ${taskId}: ${errorMessage(error)}`)
    return []
  }
  const rewritten: string[] = []
  const skipped = (id: string) => isNoteCheckboxProjectionClaimed(deps.vaultPath, id) || deps.deletedLocally?.(id)
  for (const { kind, id } of bodies) {
    if (skipped(id)) continue
    await enqueue(claimKey(deps.vaultPath, id), async () => {
      if (skipped(id)) return
      const record = await deps.loadBody(kind, id)
      if (!record?.body) return
      const result = await rewrite(record.body)
      if (!result.changed) return
      // A pure cache re-projection is a mechanical write: the body keeps its updatedAt, so it
      // never jumps in Updated sort (TIN6, TIN7 link text).
      await deps.saveBody(kind, record, { ...record, body: result.body })
      rewritten.push(id)
    }).catch((error: unknown) => {
      deps.onError?.(`Unable to update the checklist in ${id}: ${errorMessage(error)}`)
    })
  }
  return rewritten
}

export async function projectTaskStatusIntoClosedBodies(task: Pick<TaskRecord, 'id' | 'status'>, deps: NoteCheckboxProjectionDeps): Promise<string[]> {
  const { applyTaskStatusesToNoteCheckboxes } = await loadNoteCheckboxTasks()
  return projectRewriteIntoClosedBodies(task.id, deps, (body) => applyTaskStatusesToNoteCheckboxes(body, (taskId) => (taskId === task.id ? task.status : undefined)))
}

/** Re-projects `task`'s name into the link text of closed notes and reports. Mechanical: no updatedAt bump. */
export async function projectTaskNameIntoClosedBodies(task: Pick<TaskRecord, 'id' | 'name'>, deps: NoteCheckboxProjectionDeps): Promise<string[]> {
  const { applyTaskNamesToNoteCheckboxes } = await loadNoteCheckboxTasks()
  return projectRewriteIntoClosedBodies(task.id, deps, (body) => applyTaskNamesToNoteCheckboxes(body, (taskId) => (taskId === task.id ? task.name : undefined)))
}

// The mutation-coordinator setup registers how to reach the read model and
// save bodies, so the device index's status transitions project the same way.
let registeredDeps: (() => NoteCheckboxProjectionDeps | null) | null = null

export function registerNoteCheckboxProjectionDeps(deps: () => NoteCheckboxProjectionDeps | null) {
  registeredDeps = deps
}

/**
 * A device index write batch's `transitions` (the reported fields as the index held them
 * before and after), on both platforms: the window never reads the index before the batch;
 * the owner tells it what changed.
 * - A task status change is projected into closed notes and reports, whichever window or
 *   device wrote it: the reacting window is the vault's only projector (S16), so a save is
 *   projected once. A status the index did not hold before (a new task) is no transition.
 * - A body whose linked checkboxes flipped patches those tasks (TIN1), own writes
 *   included: the in-app editor's ticks arrive this way too.
 */
export async function reactToIndexTransitions(
  transitions: ReadonlyArray<ReadModelFieldTransition>,
  deps: NoteCheckboxProjectionDeps | null = registeredDeps?.() ?? null,
): Promise<void> {
  if (!deps) return
  const projections = transitions.flatMap((transition) => {
    if (transition.kind !== 'task' || !transition.before) return []
    if (transition.field === 'status') return [projectTaskStatusIntoClosedBodies({ id: transition.id, status: transition.after as TaskRecord['status'] }, deps)]
    if (transition.field === 'name' && typeof transition.after === 'string') return [projectTaskNameIntoClosedBodies({ id: transition.id, name: transition.after }, deps)]
    return []
  })
  await Promise.all([...projections, reconcileNoteCheckboxTicks(transitions, deps), reconcileNoteCheckboxNames(transitions, deps)])
}

/** What the vault's windows tell each other about the ticks lease (S16). */
export type NoteCheckboxHandoffMessage = { type: 'applied'; batch: string } | { type: 'released' }
export type NoteCheckboxHandoffChannel = {
  post: (message: NoteCheckboxHandoffMessage) => void
  subscribe: (listener: (message: NoteCheckboxHandoffMessage) => void) => () => void
}

/** The same-origin windows of a vault (Electron's renderers); null where there is one window. */
function broadcastHandoffChannel(vaultPath: string): NoteCheckboxHandoffChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  const name = `poutine.note-checkbox-ticks:${trimTrailingSlashes(vaultPath)}`
  return {
    post: (message) => {
      const channel = new BroadcastChannel(name)
      channel.postMessage(message)
      channel.close()
    },
    subscribe: (listener) => {
      const channel = new BroadcastChannel(name)
      channel.onmessage = (event: MessageEvent<NoteCheckboxHandoffMessage>) => listener(event.data)
      return () => channel.close()
    },
  }
}

const remembered = 64

function rememberBounded<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key)
  map.set(key, value)
  evictToSize(map, remembered)
}

/**
 * The vault's one reactor to index transitions among this device's windows (S27): each batch
 * reaches every window of the vault, and only the holder of the vault's `note-checkbox-ticks`
 * run lease reacts, so a tick is saved once and an uncheck never races another window's.
 * The handoff loses no batch (S16): the holder says each batch it applied, every other window
 * keeps the batches it skipped until one is said applied, and the window that takes the lease
 * (when the holder releases it, or at its next batch after the holder closed) applies the ones
 * left first. `dispose` (the window left the vault or closes) waits for the batch in hand, then
 * gives the lease up.
 */
export function createNoteCheckboxReconciler(
  vaultPath: string,
  lease: RoutineRunLease = createRoutineRunLease(vaultPath, { purpose: 'note-checkbox-ticks' }),
  channel: NoteCheckboxHandoffChannel | null = broadcastHandoffChannel(vaultPath),
) {
  const unapplied = new Map<string, ReadonlyArray<ReadModelFieldTransition>>()
  const applied = new Map<string, true>()
  let disposed = false
  let inHand: Promise<unknown> = Promise.resolve()
  const run = (step: () => Promise<void>) => {
    const next = (async () => {
      await inHand
      return step()
    })()
    // best-effort: a failed checkbox step must not block the next
    inHand = next.catch(() => undefined)
    return next
  }
  const resolveDeps = (deps: NoteCheckboxProjectionDeps | null | undefined) => (deps === undefined ? registeredDeps?.() ?? null : deps)
  const apply = async (batch: string, transitions: ReadonlyArray<ReadModelFieldTransition>, deps: NoteCheckboxProjectionDeps | null | undefined) => {
    await reactToIndexTransitions(transitions, resolveDeps(deps))
    unapplied.delete(batch)
    rememberBounded(applied, batch, true)
    channel?.post({ type: 'applied', batch })
  }
  const takeLease = async (deps: NoteCheckboxProjectionDeps | null | undefined) => {
    if (!await lease.acquire()) return false
    for (const [batch, transitions] of [...unapplied]) await apply(batch, transitions, deps)
    return true
  }
  const unsubscribe = channel?.subscribe((message) => {
    if (message.type === 'applied') {
      unapplied.delete(message.batch)
      rememberBounded(applied, message.batch, true)
    } else if (unapplied.size > 0) {
      void run(async () => { await takeLease(undefined) })
    }
  })
  return {
    react(transitions: ReadonlyArray<ReadModelFieldTransition>, deps?: NoteCheckboxProjectionDeps | null): Promise<void> {
      if (disposed) return Promise.resolve()
      const batch = JSON.stringify(transitions)
      return run(async () => {
        if (await takeLease(deps)) await apply(batch, transitions, deps)
        else if (!applied.has(batch)) rememberBounded(unapplied, batch, transitions)
      })
    },
    async dispose() {
      disposed = true
      unsubscribe?.()
      await inHand
      await lease.release()
      channel?.post({ type: 'released' })
    },
  }
}

/**
 * TIN1, the one owner of note → task: every linked checkbox that flipped between a note's (or
 * a report's) previously indexed body and its new one, in any occurrence (J3-1), is an intent
 * that patches its task once, from the task file as it is (the task file stays the truth). A
 * task whose own status changed in the same batch wins (a sync that merged both sides). Lines
 * flipped both ways in one batch (in one body or across bodies) are no intent: those bodies'
 * lines are re-projected from the task, so they never stay out of sync (S27). A tick on a link
 * whose task is gone is reported (`onDeadTaskLink`). Resolves when every patch has settled.
 */
export async function reconcileNoteCheckboxTicks(transitions: ReadonlyArray<ReadModelFieldTransition>, deps: NoteCheckboxProjectionDeps): Promise<void> {
  const { loadTask, saveTask } = deps
  const bodies = transitions.filter(isCheckboxBodyTransition)
  if (bodies.length === 0 || !loadTask || !saveTask) return
  const statusChanged = new Set(transitions.filter((transition) => transition.kind === 'task' && transition.field === 'status').map((transition) => transition.id))
  const { toggledNoteCheckboxTasks, taskStatusForCheckboxState } = await loadNoteCheckboxTasks()
  const intents = new Map<string, { checked: boolean | null; bodies: Array<{ kind: CheckboxBodyKind; id: string }> }>()
  for (const body of bodies) {
    for (const toggle of toggledNoteCheckboxTasks(body.before, body.after)) {
      if (statusChanged.has(toggle.taskId)) continue
      const seen = intents.get(toggle.taskId)
      const where = { kind: body.kind, id: body.id }
      if (seen === undefined) intents.set(toggle.taskId, { checked: toggle.checked, bodies: [where] })
      else intents.set(toggle.taskId, { checked: seen.checked === toggle.checked ? seen.checked : null, bodies: [...seen.bodies, where] })
    }
  }
  const { taskStatusDraftPatch } = await import('./appHelpers')
  await Promise.all([...intents].map(async ([taskId, intent]) => {
    const key = claimKey(deps.vaultPath, taskId)
    await enqueue(key, async () => {
      const task = await loadTask(taskId)
      if (!task) {
        if (intent.checked === null) return
        const where = intent.bodies[0]
        if (!where) return
        deps.onDeadTaskLink?.({ vaultPath: deps.vaultPath, bodyKind: where.kind, bodyId: where.id, taskId })
        return
      }
      if (intent.checked === null) {
        // No clear intent: the task wins, and the lines that flipped follow it again.
        for (const where of intent.bodies) await resyncBodyFromTask(where.kind, where.id, task, deps)
        return
      }
      // The status before the check is the task's own field, so an uncheck on any device restores it.
      const nextStatus = taskStatusForCheckboxState(intent.checked, task.status, task.statusBeforeCheck)
      if (!nextStatus) return
      const patch = taskStatusDraftPatch(nextStatus, undefined, task, deps.currentUserId ?? '')
      await saveTask(task, {
        ...task,
        status: patch.status,
        completedAt: patch.completedAt || undefined,
        assignees: patch.assignees ? [...patch.assignees] : task.assignees,
        statusBeforeCheck: intent.checked && task.status !== 'done' ? task.status : undefined,
        updatedAt: nowDate().toISOString(),
      })
    }).catch((error: unknown) => {
      deps.onError?.(`Unable to update the task for a checkbox in ${intent.bodies.map((where) => where.id).join(', ')}: ${errorMessage(error)}`)
    })
  }))
}

/**
 * TIN7, note → task for the name: a row-cache line whose link text changed is a rename of
 * that task, unless the task's own name changed in the same batch (the task wins, and the
 * name projection rewrites the line). A rename to the name the task already has is not a write.
 */
export async function reconcileNoteCheckboxNames(transitions: ReadonlyArray<ReadModelFieldTransition>, deps: NoteCheckboxProjectionDeps): Promise<void> {
  const { loadTask, saveTask } = deps
  const bodies = transitions.filter(isCheckboxBodyTransition)
  if (bodies.length === 0 || !loadTask || !saveTask) return
  const nameChanged = new Set(transitions.filter((transition) => transition.kind === 'task' && transition.field === 'name').map((transition) => transition.id))
  const { renamedNoteCheckboxTasks } = await loadNoteCheckboxTasks()
  const intents = new Map<string, string | null>()
  for (const body of bodies) {
    for (const rename of renamedNoteCheckboxTasks(body.before, body.after)) {
      if (nameChanged.has(rename.taskId)) continue
      const seen = intents.get(rename.taskId)
      intents.set(rename.taskId, seen === undefined || seen === rename.name ? rename.name : null)
    }
  }
  await Promise.all([...intents].map(async ([taskId, name]) => {
    if (!name) return
    await enqueue(claimKey(deps.vaultPath, taskId), async () => {
      const task = await loadTask(taskId)
      if (!task || task.name === name) return
      await saveTask(task, { ...task, name, updatedAt: nowDate().toISOString() })
    }).catch((error: unknown) => {
      deps.onError?.(`Unable to rename ${taskId} from a note: ${errorMessage(error)}`)
    })
  }))
}

/** A body's lines linking `task` re-projected from its status: through an open note panel's editor, else from the file. */
async function resyncBodyFromTask(kind: CheckboxBodyKind, id: string, task: Pick<TaskRecord, 'id' | 'status'>, deps: NoteCheckboxProjectionDeps): Promise<void> {
  const { applyTaskStatusesToNoteCheckboxes } = await loadNoteCheckboxTasks()
  const rewriters = kind === 'note' ? claimRewriters.get(claimKey(deps.vaultPath, id)) : undefined
  if (rewriters?.size) {
    for (const rewriter of rewriters) rewriter((body) => applyTaskStatusesToNoteCheckboxes(body, (taskId) => (taskId === task.id ? task.status : undefined)).body, 'mechanical')
    return
  }
  if (kind === 'note' && (isNoteCheckboxProjectionClaimed(deps.vaultPath, id) || deps.deletedLocally?.(id))) return
  await enqueue(claimKey(deps.vaultPath, id), async () => {
    const record = await deps.loadBody(kind, id)
    if (!record?.body) return
    const { applyTaskStatusesToNoteCheckboxes } = await loadNoteCheckboxTasks()
    const result = applyTaskStatusesToNoteCheckboxes(record.body, (taskId) => (taskId === task.id ? task.status : undefined))
    if (!result.changed) return
    await deps.saveBody(kind, record, { ...record, body: result.body })
  })
}

/**
 * Rewrites a note's body as `rewrite` says: through the open panel's editor while one holds
 * the note, else from its file through the object-mutation coordinator (the "Make plain
 * checkbox" notice action, TIN5). Resolves to whether a rewrite was applied.
 */
export async function rewriteNoteBody(vaultPath: string, noteId: string, rewrite: (body: string) => string, deps: NoteCheckboxProjectionDeps | null = registeredDeps?.() ?? null, kind: CheckboxBodyKind = 'note'): Promise<boolean> {
  const key = claimKey(vaultPath, noteId)
  const rewriters = kind === 'note' ? claimRewriters.get(key) : undefined
  if (rewriters?.size) {
    for (const rewriter of rewriters) rewriter(rewrite)
    return true
  }
  if (!deps || !sameVaultRoot(deps.vaultPath, vaultPath)) return false
  return enqueue(key, async () => {
    const record = await deps.loadBody(kind, noteId)
    if (!record?.body) return false
    const body = rewrite(record.body)
    if (body === record.body) return false
    await deps.saveBody(kind, record, { ...record, body, updatedAt: nowDate().toISOString() })
    return true
  })
}

/** A restored note puts its body back into an open editor. Nothing to update when no editor is open on it. */
export function replaceRestoredOpenNoteBody(vaultPath: string, noteId: string, body: string): boolean {
  return replaceOpenNoteBody(vaultPath, noteId, body)
}

/** An open note editor shows `body` (a task-delete undo putting the linked lines back). No claim: nothing to update. */
/** Whether an editor is open on the note (only notes have one, so a caller needs no kind check). */
export function hasOpenNoteEditor(vaultPath: string, noteId: string): boolean {
  return (claimRewriters.get(claimKey(vaultPath, noteId))?.size ?? 0) > 0
}

export function replaceOpenNoteBody(vaultPath: string, noteId: string, body: string): boolean {
  const rewriters = claimRewriters.get(claimKey(vaultPath, noteId))
  if (!rewriters?.size) return false
  for (const rewriter of rewriters) rewriter(() => body)
  return true
}

/** TIN5's notice action: the lines of the note or report linking the deleted `taskId` become plain checkboxes. */
export async function makePlainNoteCheckbox(link: DeadTaskLink): Promise<boolean> {
  const { unlinkNoteCheckboxTask } = await loadNoteCheckboxTasks()
  return rewriteNoteBody(link.vaultPath, link.bodyId, (body) => unlinkNoteCheckboxTask(body, link.taskId).body, undefined, link.bodyKind)
}
