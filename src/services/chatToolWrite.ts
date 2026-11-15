/**
 * Vault writes for chat tools and the sandbox bridge.
 * A write reaches save, delete, or append only after approve and
 * consumeWriteApproval for that id, tool name, and arguments.
 * Deny and timeout stop first.
 * A patch write reloads after approve and applies only its patch. The save
 * passes that object as previous and persists with fromDisk, so the file
 * written is the patch over the file at write time. A reload whose preview
 * fields differ from the dialog opens the dialog again. A patch that already
 * matches the stored object returns without a dialog and without saveObject.
 */
import type { RoutineRunNowOutcome } from './routineService'
import { stableJsonValue } from '../domain/stableJson'
import { deviceAssignmentRunsHere } from '../domain/deviceAssignment'
import { localDateKey, nowDate } from '../domain/dateKeys'
import { isUnknownArray } from '../domain/unknownText'
import { deleteUnknownMessage, singleDeleteLabel } from '../domain/deleteWording'
import { objectDisplayTitle, type ObjectTitleKind } from '../domain/objectTitles'
import {
  ChatToolApprovalGate,
  buildToolWritePreview,
  chatToolApprovalExpiredMessage,
  chatToolRoutineOffMessage,
  chatToolWriteDeniedByRoutineMessage,
  routineWriteApprovalNote,
  consumeWriteApproval,
  nextUnattendedApprovalAt,
  previewSnapshot,
  toolWriteLabel,
  writeArgumentError,
  type ApprovalDecision,
  type ApprovalOrigin,
  type ApprovalSubmitResult,
  type ScheduleWriteChoice,
  type ToolWriteContext,
  type ToolWritePreview,
} from '../domain/chatToolApproval'
import { groupQueuedWriteGrants, type QueuedWriteGrant, type QueuedWriteGrantGroup } from '../domain/queuedWriteGrants'
import { userFacingError } from '../domain/errorText/errorCore'
import { forgetQueuedWriteGrant, loadQueuedWriteGrants, rememberQueuedWriteGrant } from './queuedWriteGrantStore'
import { isObjectKind, objectKindDisplayName } from '../domain/objectKindConfig'
import { kindFromObjectReferenceId } from '../domain/objectReferenceLinks'
import { chatToolByName, chatToolObjectKinds, chatToolWritableKinds } from '../domain/chatToolDefinitions'
import { createShortId } from '../domain/ids'
import { systemProjectWriteError } from '../domain/inboxProject'
import { normalizeWorkspaceObject, objectSchemas, validateObjectFields, vaultPathForObject, type ObjectFieldSchema } from '../domain/objectSchemas'
import { chatToolRowFields, isChatToolNoteKind, isChatToolTaskKind } from '../domain/chatToolResults'
import { pushToMapList } from '../domain/mapList'
import type { NoteRecord, ObjectKind, RoutineRecord, WorkspaceObject } from '../domain/types'
import type { ListQueryInput, ReadModelGlobalSearchOptions, ReadModelGlobalSearchRow, ReadModelListKind, ReadModelListRow } from './readModel/types'
import type { VaultWriteAttribution } from './vaultWritePrecondition'
import { trimTrailingChar } from '../domain/trailingTrim'

export class ChatToolWriteError extends Error {
  readonly code = 'invalid'
  constructor(message: string) {
    super(message)
    this.name = 'ChatToolWriteError'
  }
}

/** An unattended write was queued until 08:00 and not made. The run stays needs-approval. */
class ChatToolWriteQueued extends ChatToolWriteError {
  constructor(label: string) {
    super(`Queued for approval until 8:00 AM. Not written yet. (${label})`)
    this.name = 'ChatToolWriteQueued'
  }
}

/** run_routine refused before any dialog: there is nothing the person could approve. */
export class ChatToolRunRefused extends ChatToolWriteError {
  readonly status: 'not-found' | 'disabled' | 'not-runner'
  constructor(status: 'not-found' | 'disabled' | 'not-runner', message: string) {
    super(message)
    this.name = 'ChatToolRunRefused'
    this.status = status
  }
}

type ChatToolListResult = {
  rows: ReadModelListRow<ReadModelListKind>[]
  totalCount: number
  error?: string
  loading?: boolean
}

/** `fromDisk` patches the file at write time (`SaveObjectOptions.fromDisk`). `previous` is the reloaded object, used if the save rolls back. */
export type ChatToolSaveOptions = VaultWriteAttribution & {
  createOnly?: boolean
  previous?: WorkspaceObject
  fromDisk?: (disk: WorkspaceObject | null) => WorkspaceObject | null
}

/** The app's `checkDelete` bound to its ports (a `DeleteCheck` fits). */
export type ChatToolDeleteCheck = (target: { kind: ObjectKind; id: string }, label: string) => Promise<
  { status: 'unknown' } | { status: 'clear' } | { status: 'blocked'; message: string; linkers: ReadonlyArray<{ id: string }> }
>

export type ChatToolChatLock = (chatId: string) => Promise<string | null>

export type ChatToolVault = {
  loadObject: (id: string) => Promise<WorkspaceObject | undefined> | WorkspaceObject | undefined
  saveObject: (kind: ObjectKind, object: WorkspaceObject, options?: ChatToolSaveOptions) => Promise<void>
  deleteObject: (kind: ObjectKind, id: string, previous?: WorkspaceObject, attribution?: VaultWriteAttribution) => Promise<void>
  searchVault: (query: string, options: ReadModelGlobalSearchOptions) => Promise<ReadModelGlobalSearchRow[] | null>
  listRows: (input: ListQueryInput<ReadModelListKind>) => Promise<ChatToolListResult | null>
  /** The delete check (`checkDelete`). Absent: no delete (fails closed). */
  deleteCheck?: ChatToolDeleteCheck
  /** The refusal naming the device when the source's chat isn't this device's (read-only here, R11); null when writable. Absent: no lock is checked. */
  chatLock?: ChatToolChatLock
  /** create_object of a routine: the device it is assigned to (the chatting Mac, or the default Mac). Absent: unassigned. */
  /** read_source: a source's file bytes, null when the file is gone from this vault. Absent: unavailable. */
  readSourceFile?: (ref: { sourceId: string; fileName: string }) => Promise<Uint8Array | null>
  /** read_source: the text already extracted from a source, null while there is none (an image has none; its text is recognised). Absent: the file is read. */
  readSourceText?: (sourceId: string) => Promise<string | null>
  /** read_source: the pages of an image source, each reading its stored text and its image on demand; null when the source has no pages. Absent: an image is read as one file. */
  readSourcePages?: (sourceId: string) => Promise<readonly { id: string; readText: () => Promise<string | null>; readImage: () => Promise<Uint8Array | null> }[] | null>
  /** read_source: text recognition for an image (Apple Vision). Absent where the device has none. */
  recognizeImageText?: (bytes: Uint8Array, mimeType: string) => Promise<string>
  /** run_routine, once the person approved: this window's runner runs the routine now (trigger chat), behind its own device and on/off gates. Absent: unavailable. */
  /** run_routine: this device's sync id, so a routine assigned elsewhere is refused before the approval dialog. Absent: the runner's own gate answers after approval. */
  localDeviceId?: () => string
  runRoutine?: (routineId: string) => Promise<{ status: RoutineRunNowOutcome['status'] | 'unavailable'; reportId?: string; message: string }>
}

export type ChatToolApprovalRequest = ApprovalSubmitResult

/** What a schedule chose for its runs, remembered for the run id the bridge approves under. */
export type RunWritePolicy = {
  origin: ApprovalOrigin
  choice: ScheduleWriteChoice
  /** A schedule trigger: ask queues until 08:00, allow pre-grants the run's writes. */
  unattended: boolean
  /** Vault the queued grants are stored in. Absent for a chat run. */
  vaultRoot?: string
  routineId?: string
  /** Epoch ms of the 08:00 this run's queued writes wait for. */
  dueAt?: number
}

export type ChatToolApprovalPrompt = (pending: ChatToolApprovalRequest) => void

export const chatToolApprovalGate = new ChatToolApprovalGate()

let vault: ChatToolVault | null = null
let approvalPrompt: ChatToolApprovalPrompt | null = null

export function registerChatToolVault(next: ChatToolVault | null): void {
  vault = next
}

export function registerChatToolApprovalPrompt(next: ChatToolApprovalPrompt | null): void {
  approvalPrompt = next
}

export function chatToolVault(): ChatToolVault | null {
  return vault
}

export function validatedObjectForWrite(kind: ObjectKind, merged: Record<string, unknown>, now: string): WorkspaceObject {
  const schema = objectSchemas[kind]
  const knownKeys = new Set(schema.fields.map((field) => field.key))
  for (const key of Object.keys(merged)) {
    if (!knownKeys.has(key)) throw new ChatToolWriteError(`Unknown field "${key}" for kind "${kind}".`)
  }
  let normalized: WorkspaceObject
  try {
    normalized = normalizeWorkspaceObject(kind, merged, now)
  } catch (error) {
    throw new ChatToolWriteError(error instanceof Error ? error.message : `Invalid ${kind} object.`)
  }
  const fieldErrors = validateObjectFields(schema, normalized as unknown as Record<string, unknown>)
  const messages = Object.entries(fieldErrors)
  if (messages.length > 0) {
    throw new ChatToolWriteError(`Schema validation failed for ${kind}: ${messages.map(([key, message]) => `${key}: ${message}`).join('; ')}`)
  }
  return normalized
}

/**
 * FR89: every id a write adds to a reference field must name an existing object of the kind the
 * field references (the rule the sandbox's attachment links use), so a chat tool or the sandbox can't
 * save `projectId = 'project_nope'` or `people = ['person_nope']`. Ids the object already held are
 * not re-checked: an untouched dangling reference stays as it was (shown as Missing).
 */
export async function assertReferencesExist(
  kind: ObjectKind,
  object: WorkspaceObject,
  previous: WorkspaceObject | undefined,
  loadObject: (id: string) => Promise<WorkspaceObject | null | undefined> | WorkspaceObject | null | undefined,
): Promise<void> {
  const next = object as unknown as Record<string, unknown>
  const before = previous as unknown as Record<string, unknown> | undefined
  const ids = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
  for (const field of objectSchemas[kind].fields) {
    const target = field.references
    if (!target || (field.type !== 'id' && field.type !== 'id[]')) continue
    const held = new Set(ids(before?.[field.key]))
    for (const id of ids(next[field.key])) {
      if (held.has(id)) continue
      const found = await loadObject(id)
      if (!found || kindFromObjectReferenceId(found.id) !== target) throw new ChatToolWriteError(`${field.key} "${id}" is not an existing ${target}.`)
    }
  }
}

export function appendedNote(existing: WorkspaceObject, text: string, now: string): WorkspaceObject {
  const note = existing as NoteRecord
  const body = note.body ? `${trimTrailingChar(note.body, '\n')}\n\n${text}` : text
  return validatedObjectForWrite('note', { ...(note as unknown as Record<string, unknown>), body, id: note.id, updatedAt: now }, now)
}

function argumentError(toolName: string, args: Record<string, unknown>): ChatToolWriteError | null {
  const tool = chatToolByName(toolName)
  if (!tool) return new ChatToolWriteError(`Unknown tool: ${toolName}`)
  const message = writeArgumentError(tool, args)
  return message ? new ChatToolWriteError(message) : null
}

const runWritePolicies = new Map<string, RunWritePolicy>()
const expiredApprovalsByRun = new Map<string, string[]>()
const queuedApprovalsByRun = new Map<string, string[]>()

/** Remembers how a run's writes are approved. Null clears it. Chat runs stay interactive. */
export function registerRunWritePolicy(runId: string, policy: RunWritePolicy | null): void {
  if (!runId) return
  if (policy) runWritePolicies.set(runId, policy)
  else runWritePolicies.delete(runId)
}

/** Drops policies a test registered. */
export function resetRunWritePoliciesForTests(): void {
  runWritePolicies.clear()
}

/** Opens one dialog when no grant exists for this tool and these arguments. Does not consume the grant.
 *  An unattended schedule that asked queues until 08:00 (no dialog, no timeout). One that allowed pre-grants the write. */
export async function ensureWriteApproval(toolName: string, args: Record<string, unknown>, context: ToolWriteContext = {}, owner = '', signal?: AbortSignal, origin?: ApprovalOrigin): Promise<string | null> {
  const tool = chatToolByName(toolName)
  if (!tool || tool.annotations.readOnlyHint) return null
  const blocked = argumentError(toolName, args)
  if (blocked) throw blocked
  const policy = owner ? runWritePolicies.get(owner) : undefined
  const resolvedOrigin = origin ?? policy?.origin
  const ready = chatToolApprovalGate.findApproved(toolName, args, owner, resolvedOrigin?.chatId)
  if (ready) return ready
  // A routine set to Deny never writes unattended: no dialog, no queue, no grant.
  if (policy?.unattended && policy.choice === 'deny') throw new ChatToolWriteError(chatToolWriteDeniedByRoutineMessage)
  const delivery = policy?.unattended ? (policy.choice === 'allow' ? 'pregranted' : 'queued') : 'interactive'
  if (delivery === 'queued') {
    const label = toolWriteLabel(buildToolWritePreview(tool, args, context))
    // The same run asking again shares its queued slot. A different run records its own label.
    if (chatToolApprovalGate.findQueued(toolName, args, owner)) throw new ChatToolWriteQueued(label)
    const submitted = chatToolApprovalGate.submit(tool, args, context, owner, {
      delivery,
      ...(resolvedOrigin ? { origin: resolvedOrigin } : {}),
      ...(policy?.vaultRoot ? { vaultRoot: policy.vaultRoot } : {}),
    })
    if (owner) pushToMapList(queuedApprovalsByRun, owner, toolWriteLabel(submitted.preview))
    if (policy?.vaultRoot) {
      void rememberQueuedWriteGrant({
        vaultRoot: policy.vaultRoot,
        owner,
        tool: toolName,
        args,
        context,
        ...(resolvedOrigin ? { origin: resolvedOrigin } : {}),
        dueAt: policy.dueAt ?? nextUnattendedApprovalAt(nowDate()),
        routineId: policy.routineId ?? '',
        routineName: resolvedOrigin?.routineName ?? '',
        label: toolWriteLabel(submitted.preview),
      })
    }
    throw new ChatToolWriteQueued(label)
  }
  const pending = chatToolApprovalGate.findPending(toolName, args, owner, resolvedOrigin?.chatId)
  if (pending) return (await decisionUnlessCancelled(pending, signal)) === 'approve' ? pending.id : null
  const submitted = chatToolApprovalGate.submit(tool, args, context, owner, { delivery, ...(resolvedOrigin ? { origin: resolvedOrigin } : {}) })
  if (delivery === 'pregranted') return submitted.id
  // A chat's dialog has no expiry, so with nothing to show it (no window) the write is refused now, not left waiting.
  if (approvalPrompt) approvalPrompt(submitted)
  else chatToolApprovalGate.resolve(submitted.id, 'deny')
  const decision = await decisionUnlessCancelled(submitted, signal)
  if (decision === 'timeout') {
    // FR91: an unanswered dialog is told apart from a denial, and a run's report lists it.
    if (owner) pushToMapList(expiredApprovalsByRun, owner, toolWriteLabel(submitted.preview))
    throw new ChatToolWriteError(chatToolApprovalExpiredMessage)
  }
  return decision === 'approve' ? submitted.id : null
}

/** The slot's decision. Cancel (AI11) denies a dialog still pending, so a cancelled run cannot write once it is approved later. */
async function decisionUnlessCancelled(slot: { id: string; decision: Promise<ApprovalDecision> }, signal?: AbortSignal) {
  const deny = () => chatToolApprovalGate.resolve(slot.id, 'deny')
  if (signal?.aborted) deny()
  signal?.addEventListener('abort', deny, { once: true })
  try {
    return await slot.decision
  } finally {
    signal?.removeEventListener('abort', deny)
  }
}

/** The writes of run `owner` whose approval expired unanswered (FR91), once; the run reports them. */
export function takeExpiredApprovals(owner: string): string[] {
  const labels = expiredApprovalsByRun.get(owner) ?? []
  expiredApprovalsByRun.delete(owner)
  return labels
}

/** The writes of run `owner` that were queued until 08:00, once; the run's status becomes needs-approval. The slots stay queued. */
export function takeQueuedApprovals(owner: string): string[] {
  const labels = queuedApprovalsByRun.get(owner) ?? []
  queuedApprovalsByRun.delete(owner)
  return labels
}

/** Shows a run's queued writes. Called at 08:00, not when the run queued them. */
export function presentQueuedApprovals(owner: string): void {
  for (const pending of chatToolApprovalGate.queuedFor(owner)) approvalPrompt?.(pending)
}

/** The dialog's answer. A queued write is performed only after the user approves it.
 *  The returned text is a failed morning write, already in the user-facing form; null when there is nothing to show. */
export async function finishShownApproval(pending: ChatToolApprovalRequest, decision: 'approve' | 'deny'): Promise<string | null> {
  chatToolApprovalGate.resolve(pending.id, decision)
  const owner = pending.owner || pending.origin?.runId || ''
  if (pending.delivery === 'queued' && pending.vaultRoot && owner) void forgetQueuedWriteGrant(pending.vaultRoot, owner, pending.preview.tool, pending.args)
  if (decision !== 'approve' || pending.delivery !== 'queued') return null
  try {
    const result = await performChatToolWrite(pending.preview.tool, pending.args, pending.id, pending.origin?.runId ? { agentRunId: pending.origin.runId } : {})
    if (isFailedWrite(result)) return userFacingError(result.error, { action: 'save the approved write' })
    return null
  } catch (error) {
    return userFacingError(error, { action: 'save the approved write' })
  }
}

function isFailedWrite(result: unknown): result is { ok: false; error: unknown } {
  return result !== null && typeof result === 'object' && 'ok' in result && (result).ok === false
}

function rehydrateQueuedWriteGrant(grant: QueuedWriteGrant): void {
  const tool = chatToolByName(grant.tool)
  if (!tool || tool.annotations.readOnlyHint) return
  if (chatToolApprovalGate.findQueued(grant.tool, grant.args, grant.owner)) return
  chatToolApprovalGate.submit(tool, grant.args, grant.context, grant.owner, {
    delivery: 'queued',
    ...(grant.origin ? { origin: grant.origin } : {}),
    vaultRoot: grant.vaultRoot,
  })
}

/** Puts a vault's persisted queued writes back on the gate. Does not rewrite the run report. */
export async function resumeQueuedWriteGrants(root: string): Promise<QueuedWriteGrantGroup[]> {
  const grants = await loadQueuedWriteGrants(root)
  for (const grant of grants) rehydrateQueuedWriteGrant(grant)
  return groupQueuedWriteGrants(grants)
}

export function releaseWriteApproval(id: string): void {
  chatToolApprovalGate.release(id)
}

export function releaseWriteApprovalsForRun(owner: string): void {
  chatToolApprovalGate.releaseOwner(owner)
}

/** Consumes one approve grant. A passed id is that grant; otherwise the open grant for this tool is used. Deny and timeout throw and do not save. */
/** Asks (or takes the passed grant) and holds it unspent, so the caller can look at the target once more before `spendWrite`. */
async function heldWrite(toolName: string, args: Record<string, unknown>, context: ToolWriteContext = {}, approvalId?: string, signal?: AbortSignal, owner = '', origin?: ApprovalOrigin): Promise<string> {
  const granted = approvalId ?? await ensureWriteApproval(toolName, args, context, owner, signal, origin)
  throwIfCancelled(signal)
  if (!granted) throw new ChatToolWriteError('The write was not approved.')
  return granted
}

/** Consumes a held grant. This is the last step before the write, after every re-check. */
function spendWrite(granted: string, toolName: string, args: Record<string, unknown>): void {
  if (!consumeWriteApproval(chatToolApprovalGate, granted, toolName, args)) {
    throw new ChatToolWriteError('The write was not approved.')
  }
}

export async function approvedWrite(toolName: string, args: Record<string, unknown>, context: ToolWriteContext = {}, approvalId?: string, signal?: AbortSignal, owner = '', origin?: ApprovalOrigin): Promise<string> {
  const granted = await heldWrite(toolName, args, context, approvalId, signal, owner, origin)
  spendWrite(granted, toolName, args)
  return granted
}

function recordOf(value: WorkspaceObject): Record<string, unknown> {
  return value as unknown as Record<string, unknown>
}

function stringField(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === 'string' ? record[key] : ''
}

const writtenByResult = new WeakMap<object, WorkspaceObject>()

/** The object a successful `performChatToolWrite` saved. The tool result itself stays the summary row. */
export function writtenChatToolObject(result: object): WorkspaceObject | undefined {
  return writtenByResult.get(result)
}

function writeResult(tool: string, object: WorkspaceObject, approvalId: string) {
  const kind = kindFromObjectReferenceId(object.id) ?? ''
  const record = recordOf(object)
  const result = {
    ok: true as const,
    id: object.id,
    title: stringField(record, 'title') || stringField(record, 'name') || stringField(record, 'firstName') || object.id,
    ...chatToolRowFields(tool, {
      id: object.id,
      kind,
      createdAt: stringField(record, 'createdAt'),
      updatedAt: stringField(record, 'updatedAt'),
    }, approvalId),
  }
  writtenByResult.set(result, object)
  return result
}

function previewContext(object: WorkspaceObject | undefined, patch: Record<string, unknown>, label?: string): ToolWriteContext {
  const record = object ? recordOf(object) : null
  const before: Record<string, unknown> = {}
  if (record) {
    for (const key of Object.keys(patch)) before[key] = record[key]
  }
  const id = object?.id
  const kind = id ? kindFromObjectReferenceId(id) : null
  return {
    before: object ? before : null,
    path: id && kind && kind !== 'chat' ? vaultPathForObject(kind as ObjectKind, id) : null,
    label: label ?? null,
  }
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function withLoadedKind(context: ToolWriteContext, object: WorkspaceObject | undefined, fallback: string | null): ToolWriteContext {
  const fromObject = object ? kindFromObjectReferenceId(object.id) : null
  const kind = fromObject && fromObject !== 'chat' ? fromObject : fallback
  return kind ? { ...context, kind } : context
}

/** Null when `args.kind` is absent or matches the loaded object. */
function chatToolKindMismatch(args: Record<string, unknown>, kind: string): string | null {
  if (typeof args.kind !== 'string' || args.kind === kind) return null
  return `kind "${args.kind}" does not match this ${kind}.`
}

function assigneeValues(object: WorkspaceObject | undefined): unknown[] {
  if (!object) return []
  const current = recordOf(object).assignees
  return isUnknownArray(current) ? [...current] : []
}

function completionDay(args: Record<string, unknown>, status: string, stored: string): string {
  if (typeof args.completedAt === 'string') return args.completedAt
  if (status === 'done') return stored
  return localDateKey()
}

function completeWriteContext(args: Record<string, unknown>, object: WorkspaceObject | undefined): ToolWriteContext {
  const record = object ? recordOf(object) : null
  const status = record ? stringField(record, 'status') : ''
  const stored = record ? stringField(record, 'completedAt') : ''
  return {
    before: object ? { status, completedAt: stored } : null,
    after: { status: 'done', completedAt: completionDay(args, status, stored) },
    path: object ? vaultPathForObject('task', object.id) : null,
  }
}

function referenceField(kind: ObjectKind, field: string): ObjectFieldSchema | null {
  const fields = objectSchemas[kind].fields
  if (field === 'assigneeId') {
    const assignees = fields.find((item) => item.key === 'assignees' && item.references)
    if (assignees) return assignees
  }
  return fields.find((item) => item.key === field && item.references) ?? null
}

function referenceLinkPatch(kind: ObjectKind, field: string, toId: string): Record<string, unknown> {
  const schemaField = referenceField(kind, field)
  if (!schemaField) throw new ChatToolWriteError(`${field} is not a reference field.`)
  return { [schemaField.key]: schemaField.type === 'id[]' ? [toId] : toId }
}

function linkWriteContext(args: Record<string, unknown>, object: WorkspaceObject | undefined): ToolWriteContext {
  const field = typeof args.field === 'string' ? args.field : ''
  const toId = typeof args.toId === 'string' ? args.toId : ''
  const kindName = object ? kindFromObjectReferenceId(object.id) : null
  const kind = kindName && kindName !== 'chat' ? kindName as ObjectKind : null
  if (!object || !kind) return { before: null }
  const linkPatch = referenceLinkPatch(kind, field, toId)
  const record = recordOf(object)
  const before: Record<string, unknown> = {}
  for (const key of Object.keys(linkPatch)) before[key] = record[key]
  return { before, after: linkPatch, path: vaultPathForObject(kind, object.id) }
}

function patchMatches(object: WorkspaceObject, patch: Record<string, unknown>): boolean {
  const record = recordOf(object)
  return Object.keys(patch).every((key) => stableJsonValue(record[key]) === stableJsonValue(patch[key]))
}

/** The loaded object's display title, its id when the kind has no title. */
function loadedObjectLabel(object: WorkspaceObject): string {
  const kind = kindFromObjectReferenceId(object.id)
  return kind ? objectDisplayTitle(kind as ObjectTitleKind, recordOf(object)) : object.id
}

/** Preview fields for one write. Kind and path come from the loaded object. The dialog and the post-approve reload compare this `before` map. */
export function chatToolWriteContext(toolName: string, args: Record<string, unknown>, object: WorkspaceObject | undefined): ToolWriteContext {
  const fallback = toolName === 'create_object' && typeof args.kind === 'string'
    ? args.kind
    : toolName === 'append_note'
      ? 'note'
      : toolName === 'complete_task' || toolName === 'reassign_task'
        ? 'task'
        : null
  // An existing object is named by its own title, never by the model's arguments (FR39).
  const finish = (context: ToolWriteContext) => withLoadedKind(object ? { ...context, label: loadedObjectLabel(object) } : context, object, fallback)
  if (toolName === 'create_object') {
    const fields = plainRecord(args.fields) ?? {}
    return finish(previewContext(undefined, fields, stringField(fields, 'name') || stringField(fields, 'title')))
  }
  if (toolName === 'reassign_task') {
    const assigneeId = typeof args.assigneeId === 'string' ? args.assigneeId : ''
    return finish({
      before: object ? { assignees: assigneeValues(object) } : null,
      after: { assignees: [assigneeId] },
      path: object ? vaultPathForObject('task', object.id) : null,
    })
  }
  if (toolName === 'link_objects') return finish(linkWriteContext(args, object))
  if (toolName === 'run_routine') return finish({ runNote: ['Runs this routine now and writes its report.', routineWriteApprovalNote(object as RoutineRecord | undefined ?? {})].filter(Boolean).join('\n') })
  if (toolName === 'complete_task') return finish(completeWriteContext(args, object))
  // An append reads the body it extends and a delete removes every field, so each approval snapshots exactly those.
  if (toolName === 'append_note') return finish(previewContext(object, { body: null }))
  if (toolName === 'delete_object') return finish(previewContext(object, object ? recordOf(object) : {}))
  if (toolName === 'update_object') return finish(previewContext(object, plainRecord(args.fields) ?? {}))
  return finish({})
}

/** Loads the target when the vault is open and rejects a kind that disagrees with that object. */
export async function chatToolApprovalContextFor(toolName: string, args: Record<string, unknown>): Promise<ToolWriteContext> {
  const blocked = argumentError(toolName, args)
  if (blocked) throw blocked
  const id = typeof args.id === 'string' ? args.id : typeof args.fromId === 'string' ? args.fromId : ''
  const object = id && vault ? await vault.loadObject(id) : undefined
  if (toolName === 'delete_object') {
    if (!vault) throw new ChatToolWriteError('The vault is not open for chat writes.')
    if (!object) throw new ChatToolWriteError('Object not found.')
  }
  if (toolName === 'run_routine') {
    if (!object || kindFromObjectReferenceId(object.id) !== 'routine') throw new ChatToolRunRefused('not-found', 'Routine not found.')
    if (recordOf(object).enabled !== true) throw new ChatToolRunRefused('disabled', chatToolRoutineOffMessage)
    if (vault?.localDeviceId && !deviceAssignmentRunsHere(typeof recordOf(object).runsOnDeviceId === 'string' ? recordOf(object).runsOnDeviceId as string : undefined, vault.localDeviceId())) {
      throw new ChatToolRunRefused('not-runner', 'This routine runs on another device.')
    }
  }
  if (object && (toolName === 'delete_object' || toolName === 'update_object' || toolName === 'link_objects')) {
    const kindName = kindFromObjectReferenceId(object.id)
    const message = kindName && kindName !== 'chat' && toolName !== 'link_objects' ? chatToolKindMismatch(args, kindName) : null
    if (message) throw new ChatToolWriteError(message)
    if (kindName && kindName !== 'chat' && toolName === 'delete_object') await assertChatToolChangeAllowed(kindName, object, { deleting: true })
    if (toolName === 'update_object') assertSystemProjectWrite(object, plainRecord(args.fields) ?? {})
    if (toolName === 'link_objects' && kindName && kindName !== 'chat') {
      const field = typeof args.field === 'string' ? args.field : ''
      const toId = typeof args.toId === 'string' ? args.toId : ''
      assertSystemProjectWrite(object, referenceLinkPatch(asObjectKind(kindName), field, toId))
    }
  }
  return chatToolWriteContext(toolName, args, object ?? undefined)
}

function requireVault(): ChatToolVault {
  if (!vault) throw new ChatToolWriteError('The vault is not open for chat writes.')
  return vault
}

function projectTarget(object: WorkspaceObject) {
  const record = recordOf(object)
  return {
    id: object.id,
    system: record.system === true ? true : undefined,
    name: typeof record.name === 'string' ? record.name : undefined,
    parentProjectId: typeof record.parentProjectId === 'string' ? record.parentProjectId : undefined,
  }
}

function assertSystemProjectWrite(object: WorkspaceObject, fields: Record<string, unknown>) {
  const reason = systemProjectWriteError(kindFromObjectReferenceId(object.id), projectTarget(object), { fields })
  if (reason) throw new ChatToolWriteError(reason)
}

export async function refuseChatToolObjectChange(
  kind: string,
  object: WorkspaceObject,
  change: { fields?: Record<string, unknown>; deleting?: boolean },
  deleteCheck?: ChatToolDeleteCheck,
  chatLock?: ChatToolChatLock,
): Promise<string> {
  const locked = systemProjectWriteError(kind, projectTarget(object), change)
  if (locked) return locked
  if ((change.fields || change.deleting) && chatLock) {
    const chatId = (object as { chatId?: unknown }).chatId
    const refusal = typeof chatId === 'string' && chatId ? await chatLock(chatId) : null
    if (refusal !== null) return refusal
  }
  if (!change.deleting) return ''
  if (!(chatToolObjectKinds as readonly string[]).includes(kind) || !isObjectKind(kind)) return ''
  if (!deleteCheck) return deleteUnknownMessage
  const check = await deleteCheck({ kind, id: object.id }, singleDeleteLabel(kind, objectDisplayTitle(kind, recordOf(object))))
  if (check.status === 'unknown') return deleteUnknownMessage
  if (check.status === 'blocked') return `${check.message} Linked from: ${check.linkers.map((linker) => linker.id).join(', ')}.`
  return ''
}

async function assertChatToolChangeAllowed(kind: string, object: WorkspaceObject, change: { fields?: Record<string, unknown>; deleting?: boolean }) {
  const store = vault
  const reason = await refuseChatToolObjectChange(kind, object, change, store?.deleteCheck, store?.chatLock)
  if (reason) throw new ChatToolWriteError(reason)
}

/** Decision 13: a chat writes no routine, report or Learn kind (`[chat] writable = false`), whatever the approval would say. */
function assertChatWritableKind(kind: string): void {
  if (!(chatToolWritableKinds as readonly string[]).includes(kind)) {
    throw new ChatToolWriteError(`A chat can't write ${isObjectKind(kind) ? `a ${objectKindDisplayName(kind)}` : 'this'}.`)
  }
}

function asObjectKind(kind: string): ObjectKind {
  if (!(chatToolObjectKinds as readonly string[]).includes(kind)) throw new ChatToolWriteError(`Unknown kind "${kind}".`)
  return kind as ObjectKind
}

/** A chat tool write's run: its cancel signal, and the sandboxed agent run that makes it, if any. */
export type ChatToolWriteRun = { signal?: AbortSignal; agentRunId?: string; /** The chat whose model asked: its dialog shows in that chat. */ chatId?: string }

/** A chat's own write is asked in that chat's panel. */
function chatOrigin(run: ChatToolWriteRun): ApprovalOrigin | undefined {
  return run.chatId ? { source: 'chat', chatId: run.chatId } : undefined
}

/** The write attribution of `run` (FR87): set only for a sandboxed agent run's own write. */
function writeAttribution(run: ChatToolWriteRun): VaultWriteAttribution {
  return run.agentRunId ? { agentRunId: run.agentRunId } : {}
}

function throwIfCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new ChatToolWriteError('The tool was cancelled.')
}

export async function performChatToolWrite(name: string, args: Record<string, unknown>, approvalId?: string, run: ChatToolWriteRun = {}): Promise<unknown> {
  try {
    throwIfCancelled(run.signal)
    if (name === 'delete_object') return await deleteChatObject(args, approvalId, run)
    if (name === 'create_object') return await createChatObject(args, approvalId, run)
    if (name === 'update_object') return await updateChatObject(args, approvalId, run)
    if (name === 'append_note') return await appendChatNote(args, approvalId, run)
    if (name === 'complete_task') return await completeChatTask(args, approvalId, run)
    if (name === 'reassign_task') return await reassignChatTask(args, approvalId, run)
    if (name === 'link_objects') return await linkChatObjects(args, approvalId, run)
    return { ok: false, error: `Unknown tool: ${name}` }
  } catch (error) {
    if (error instanceof ChatToolWriteError) return { ok: false, error: error.message }
    throw error
  }
}

async function loadPatchTarget(id: string, missing: string, wrongKind: string, kindIs: (kind: string) => boolean): Promise<{ store: ChatToolVault; object: WorkspaceObject; kind: ObjectKind }> {
  const store = requireVault()
  const object = await store.loadObject(id)
  if (!object) throw new ChatToolWriteError(missing)
  const kindName = kindFromObjectReferenceId(object.id)
  if (!kindName || kindName === 'chat' || !kindIs(kindName)) throw new ChatToolWriteError(wrongKind)
  return { store, object, kind: asObjectKind(kindName) }
}

/**
 * Approve, reload, and save only the patch. A reload that disagrees with the
 * preview opens the dialog again and does not save the stale snapshot.
 */
async function saveApprovedPatch(
  toolName: string,
  args: Record<string, unknown>,
  approvalId: string | undefined,
  id: string,
  missing: string,
  wrongKind: string,
  kindIs: (kind: string) => boolean,
  patch: (object: WorkspaceObject, now: string) => WorkspaceObject,
  unchanged?: (object: WorkspaceObject) => boolean,
  prepare?: (object: WorkspaceObject) => void | Promise<void>,
  run: ChatToolWriteRun = {},
): Promise<{ object: WorkspaceObject; granted: string }> {
  let passedId = approvalId
  for (;;) {
    const seen = await loadPatchTarget(id, missing, wrongKind, kindIs)
    await prepare?.(seen.object)
    const context = chatToolWriteContext(toolName, args, seen.object)
    const remembered = passedId ? chatToolApprovalGate.approvalBeforeJson(passedId) : null
    const expected = remembered ?? previewSnapshot(context.before ?? {}) ?? '{}'
    await assertReferencesExist(seen.kind, patch(seen.object, nowDate().toISOString()), seen.object, seen.store.loadObject)
    if (unchanged?.(seen.object)) {
      if (passedId) consumeWriteApproval(chatToolApprovalGate, passedId, toolName, args)
      return { object: seen.object, granted: '' }
    }
    const ownGrant = passedId === undefined
    const granted = await heldWrite(toolName, args, context, passedId, run.signal, '', chatOrigin(run))
    passedId = undefined
    try {
      const fresh = await loadPatchTarget(id, missing, wrongKind, kindIs)
      if (unchanged?.(fresh.object)) {
        spendWrite(granted, toolName, args)
        return { object: fresh.object, granted }
      }
      const freshBefore = previewSnapshot(chatToolWriteContext(toolName, args, fresh.object).before ?? {}) ?? '{}'
      if (freshBefore !== expected) {
        // What the grant covered is gone: drop it and ask again.
        releaseWriteApproval(granted)
        continue
      }
      const now = nowDate().toISOString()
      const object = patch(fresh.object, now)
      throwIfCancelled(run.signal)
      spendWrite(granted, toolName, args)
      await fresh.store.saveObject(fresh.kind, object, {
        ...writeAttribution(run),
        previous: fresh.object,
        fromDisk: (disk) => {
          if (!disk || disk.id !== fresh.object.id) throw new ChatToolWriteError(missing)
          return patch(disk, now)
        },
      })
      return { object, granted }
    } finally {
      if (ownGrant) releaseWriteApproval(granted)
    }
  }
}

async function createChatObject(args: Record<string, unknown>, approvalId?: string, run: ChatToolWriteRun = {}) {
  const kind = asObjectKind(typeof args.kind === 'string' ? args.kind : '')
  assertChatWritableKind(kind)
  const fields = args.fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new ChatToolWriteError('fields must be an object')
  const blocked = argumentError('create_object', args)
  if (blocked) throw blocked
  const store = requireVault()
  const now = nowDate().toISOString()
  const object = validatedObjectForWrite(kind, {
    ...(fields as Record<string, unknown>),
    id: createShortId(kind),
    createdAt: now,
    updatedAt: now,
  }, now)
  await assertReferencesExist(kind, object, undefined, store.loadObject)
  const granted = await approvedWrite('create_object', args, chatToolWriteContext('create_object', args, undefined), approvalId, run.signal, '', chatOrigin(run))
  throwIfCancelled(run.signal)
  await store.saveObject(kind, object, { createOnly: true, ...writeAttribution(run) })
  return writeResult('create_object', object, granted)
}

async function updateChatObject(args: Record<string, unknown>, approvalId?: string, run: ChatToolWriteRun = {}) {
  const id = typeof args.id === 'string' ? args.id : ''
  const fields = plainRecord(args.fields)
  if (!fields) throw new ChatToolWriteError('fields must be an object')
  const blocked = argumentError('update_object', args)
  if (blocked) throw blocked
  const { object, granted } = await saveApprovedPatch(
    'update_object',
    args,
    approvalId,
    id,
    'Object not found.',
    'This object cannot be updated.',
    (kind) => {
      const message = chatToolKindMismatch(args, kind)
      if (message) throw new ChatToolWriteError(message)
      assertChatWritableKind(kind)
      return true
    },
    (object, now) => validatedObjectForWrite(asObjectKind(kindFromObjectReferenceId(object.id) as string), { ...recordOf(object), ...fields, id: object.id, updatedAt: now }, now),
    (object) => patchMatches(object, fields),
    async (object) => {
      assertSystemProjectWrite(object, fields)
      await assertChatToolChangeAllowed(kindFromObjectReferenceId(object.id) ?? '', object, { fields })
    },
    run,
  )
  return writeResult('update_object', object, granted)
}

async function deleteChatObject(args: Record<string, unknown>, approvalId?: string, run: ChatToolWriteRun = {}) {
  const id = typeof args.id === 'string' ? args.id : ''
  const blocked = argumentError('delete_object', args)
  if (blocked) throw blocked
  const store = requireVault()
  const existing = await store.loadObject(id)
  if (!existing) throw new ChatToolWriteError('Object not found.')
  const kindName = kindFromObjectReferenceId(existing.id)
  if (!kindName || kindName === 'chat') throw new ChatToolWriteError('This object cannot be deleted.')
  const kind = asObjectKind(kindName)
  assertChatWritableKind(kind)
  const mismatch = chatToolKindMismatch(args, kind)
  if (mismatch) throw new ChatToolWriteError(mismatch)
  await assertChatToolChangeAllowed(kind, existing, { deleting: true })
  const context = chatToolWriteContext('delete_object', args, existing)
  const expected = (approvalId ? chatToolApprovalGate.approvalBeforeJson(approvalId) : null) ?? previewSnapshot(context.before ?? {}) ?? '{}'
  const granted = await heldWrite('delete_object', args, context, approvalId, run.signal, '', chatOrigin(run))
  try {
    const fresh = await store.loadObject(id)
    if (!fresh) throw new ChatToolWriteError('Object not found.')
    if ((previewSnapshot(chatToolWriteContext('delete_object', args, fresh).before ?? {}) ?? '{}') !== expected) {
      releaseWriteApproval(granted)
      throw new ChatToolWriteError('The object changed after it was approved. Nothing was deleted.')
    }
    await assertChatToolChangeAllowed(kind, fresh, { deleting: true })
    throwIfCancelled(run.signal)
    spendWrite(granted, 'delete_object', args)
    await store.deleteObject(kind, id, fresh, writeAttribution(run))
    return { ...writeResult('delete_object', fresh, granted), deleted: true }
  } finally {
    if (!approvalId) releaseWriteApproval(granted)
  }
}

async function appendChatNote(args: Record<string, unknown>, approvalId?: string, run: ChatToolWriteRun = {}) {
  const id = typeof args.id === 'string' ? args.id : ''
  const text = typeof args.text === 'string' ? args.text : ''
  const blocked = argumentError('append_note', args)
  if (blocked) throw blocked
  const { object, granted } = await saveApprovedPatch(
    'append_note',
    args,
    approvalId,
    id,
    'Note not found.',
    'Note not found.',
    (kind) => isChatToolNoteKind(kind),
    (object, now) => appendedNote(object, text, now),
    undefined,
    undefined,
    run,
  )
  return writeResult('append_note', object, granted)
}

async function completeChatTask(args: Record<string, unknown>, approvalId?: string, run: ChatToolWriteRun = {}) {
  const id = typeof args.id === 'string' ? args.id : ''
  const blocked = argumentError('complete_task', args)
  if (blocked) throw blocked
  let day = ''
  const { object, granted } = await saveApprovedPatch(
    'complete_task',
    args,
    approvalId,
    id,
    'Task not found.',
    'Task not found.',
    (kind) => isChatToolTaskKind(kind),
    (object, now) => validatedObjectForWrite('task', { ...recordOf(object), status: 'done', completedAt: day, id: object.id, updatedAt: now }, now),
    (object) => {
      const record = recordOf(object)
      return stringField(record, 'status') === 'done' && stringField(record, 'completedAt') === day
    },
    (object) => {
      const record = recordOf(object)
      day = completionDay(args, stringField(record, 'status'), stringField(record, 'completedAt'))
    },
    run,
  )
  return writeResult('complete_task', object, granted)
}

async function reassignChatTask(args: Record<string, unknown>, approvalId?: string, run: ChatToolWriteRun = {}) {
  const id = typeof args.id === 'string' ? args.id : ''
  const assigneeId = typeof args.assigneeId === 'string' ? args.assigneeId : ''
  const blocked = argumentError('reassign_task', args)
  if (blocked) throw blocked
  const { object, granted } = await saveApprovedPatch(
    'reassign_task',
    args,
    approvalId,
    id,
    'Task not found.',
    'Task not found.',
    (kind) => isChatToolTaskKind(kind),
    (object, now) => validatedObjectForWrite('task', { ...recordOf(object), assignees: [assigneeId], id: object.id, updatedAt: now }, now),
    (object) => stableJsonValue(assigneeValues(object)) === stableJsonValue([assigneeId]),
    undefined,
    run,
  )
  return writeResult('reassign_task', object, granted)
}

async function linkChatObjects(args: Record<string, unknown>, approvalId?: string, run: ChatToolWriteRun = {}) {
  const fromId = typeof args.fromId === 'string' ? args.fromId : ''
  const toId = typeof args.toId === 'string' ? args.toId : ''
  const field = typeof args.field === 'string' ? args.field : ''
  const blocked = argumentError('link_objects', args)
  if (blocked) throw blocked
  const { object, granted } = await saveApprovedPatch(
    'link_objects',
    args,
    approvalId,
    fromId,
    'Object not found.',
    'This object cannot be linked.',
    (kind) => { assertChatWritableKind(kind); return true },
    (object, now) => {
      const kind = asObjectKind(kindFromObjectReferenceId(object.id) as string)
      return validatedObjectForWrite(kind, { ...recordOf(object), ...referenceLinkPatch(kind, field, toId), id: object.id, updatedAt: now }, now)
    },
    (object) => {
      const kindName = kindFromObjectReferenceId(object.id)
      if (!kindName || kindName === 'chat') return false
      return patchMatches(object, referenceLinkPatch(asObjectKind(kindName), field, toId))
    },
    (object) => {
      const kindName = kindFromObjectReferenceId(object.id)
      if (!kindName || kindName === 'chat') return
      assertSystemProjectWrite(object, referenceLinkPatch(asObjectKind(kindName), field, toId))
    },
    run,
  )
  return writeResult('link_objects', object, granted)
}

export function chatToolWritePreview(toolName: string, args: Record<string, unknown>, context: ToolWriteContext = {}): ToolWritePreview {
  const tool = chatToolByName(toolName)
  if (!tool) throw new ChatToolWriteError(`Unknown tool: ${toolName}`)
  return buildToolWritePreview(tool, args, context)
}
