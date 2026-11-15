import { aiMayWriteField } from './aiFieldPolicy'
import { kindChatPolicy, kindFieldPolicy } from './kindData'
import type { ChatToolDefinition } from './chatToolDefinitions'
import { isObjectKind, objectKindDisplayName, objectKindForId } from './objectKindConfig'
import type { ObjectKind } from './types'
import { pad2, localDateFromKey } from './dateKeys'
import { capShownText, showBidiControls } from './visibleText'
import { uniqueSorted } from './uniqueSorted'
import { stableJsonValue } from './stableJson'

const chatToolApprovalTimeoutMs = 120_000

/**
 * How long a coding agent's MCP client waits for one Poutine tool call. A chat's approval dialog has no
 * expiry, so the agent must not give up while it is open: an agent that gave up told the user a write
 * failed while its dialog stayed open. The agents' own limits are short, so every run sets this one
 * (a day: in practice, until the person answers or presses Stop).
 */
export const codingAgentToolCallTimeoutMs = 24 * 60 * 60 * 1000

/** Local hour when a schedule's queued writes become due (K1, 08:00). */
const unattendedApprovalHour = 8

/** What the dialog shows for a write that is waiting until 08:00, with no countdown. */
export const queuedApprovalWaitingLabel = 'Until 8:00 AM'

/** Where a write was asked from. The dialog names this, not only the tool. */
export type ApprovalOrigin = {
  source: 'chat' | 'routine' | 'agent'
  /** Schedule name when `source` is schedule. */
  routineName?: string
  runId?: string
  /** The coding agent's name ("Claude Code") when `source` is agent; the dialog names it, never the run id. */
  agentLabel?: string
  /** The chat that asked (its own model, or a coding agent it runs): the dialog is drawn in that chat's panel only. */
  chatId?: string
}

/** queue holds unattended writes. allow pre-grants that routine's runs. deny refuses them. */
export type ScheduleWriteChoice = 'queue' | 'allow' | 'deny'

export type ApprovalDelivery = 'interactive' | 'queued' | 'pregranted'

/** The next local 08:00 at or after `now`. */
export function nextUnattendedApprovalAt(now: Date): number {
  const due = new Date(now.getTime())
  due.setHours(unattendedApprovalHour, 0, 0, 0)
  if (due.getTime() < now.getTime()) due.setDate(due.getDate() + 1)
  return due.getTime()
}

/** Who is asking, as the dialog names it: the coding agent ("Claude Code"), the schedule, or chat. Never a run id. */
export function approvalActor(origin: ApprovalOrigin | undefined): string {
  if (origin?.source === 'agent') return origin.agentLabel?.trim() || 'A coding agent'
  if (origin?.source === 'routine') return origin.routineName?.trim() || 'A schedule'
  return 'Chat'
}

/** What each write tool does, as a verb the heading uses. A tool missing here reads as "change". */
const approvalVerbs: Readonly<Record<string, string>> = {
  create_object: 'create',
  update_object: 'change',
  delete_object: 'delete',
  link_objects: 'link',
  run_routine: 'run',
  complete_task: 'complete',
  reassign_task: 'reassign',
  append_note: 'add to',
}

/** The dialog's heading: "Claude Code wants to create a task", "A schedule wants to delete a note". */
export function approvalHeading(preview: Pick<ToolWritePreview, 'tool' | 'target'>, origin: ApprovalOrigin | undefined): string {
  const verb = approvalVerbs[preview.tool] ?? 'change'
  const kind = preview.target.kind && isObjectKind(preview.target.kind) ? objectKindDisplayName(preview.target.kind).toLowerCase() : 'item'
  const article = /^[aeiou]/u.test(kind) ? 'an' : 'a'
  return `${approvalActor(origin)} wants to ${verb} ${article} ${kind}`
}


/** A file may omit the field; the schema default is ask. */
export function routineWriteChoice(value: string | undefined): ScheduleWriteChoice {
  return value === 'allow' || value === 'deny' ? value : 'queue'
}

/** Shown when a sandbox schedule is created or edited: writes wait, or they are pre-granted. */
export function routineWriteApprovalNote(record: { actionType?: string; writeApproval?: string }): string {
  if (record.actionType !== 'sandbox') return ''
  const choice = routineWriteChoice(record.writeApproval)
  if (choice === 'deny') return "Writes from this schedule's runs are refused."
  return choice === 'allow'
    ? "Writes from this schedule's runs are allowed without asking."
    : "Writes from a scheduled run wait until 8:00 AM for approval. A run you approve in chat asks right away."
}

/** The dialog's time left, as m:ss, never below 0:00 (D-SJ4). */
export function formatApprovalTimeLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${pad2(seconds % 60)}`
}

/** What a write tool reports when the routine running it is set to refuse writes (Writes: Deny). */
export const chatToolWriteDeniedByRoutineMessage = 'The write was refused: this routine is set to deny writes.'

/** run_routine on a routine that is off. A person can still Test run it from its panel (RD-1). */
export const chatToolRoutineOffMessage = 'This routine is off. Turn it on to run it from chat, or use Test run in its panel.'

/** What a write tool reports when its approval dialog went unanswered for `chatToolApprovalTimeoutMs` (FR91). */
export const chatToolApprovalExpiredMessage = 'The write was not approved: nobody answered within 2 minutes.'

/** The line a dialog is named by in a run report or notice: the tool's title and its target. */
export function toolWriteLabel(preview: Pick<ToolWritePreview, 'title' | 'target'>): string {
  return preview.target.label ? `${preview.title} (${preview.target.label})` : preview.title
}

/** The section a scheduled run's report ends with when approvals expired unseen (FR91); '' when none did. */
export function expiredApprovalsReportNote(labels: readonly string[]): string {
  if (labels.length === 0) return ''
  return `\n\n## Writes that were not approved\n\nNobody answered within 2 minutes, so these writes were skipped:\n${labels.map((label) => `- ${label}`).join('\n')}`
}

/** The section a scheduled run's report ends with when writes were queued until 08:00; '' when none were. */
export function queuedApprovalsReportNote(labels: readonly string[]): string {
  if (labels.length === 0) return ''
  return `\n\n## Writes waiting for approval\n\nThese writes were not made. They wait until 8:00 AM:\n${labels.map((label) => `- ${label}`).join('\n')}`
}

/** The most diff characters the approval dialog shows; the rest is counted ("N more characters"). */
const chatToolApprovalDiffMaxChars = 4000

export type ApprovalDecision = 'approve' | 'deny' | 'timeout'

type ToolWriteTarget = {
  id: string | null
  kind: string | null
  path: string | null
  label: string
}

/** What the approval dialog shows before a write tool runs. */
export type ToolWritePreview = {
  tool: string
  title: string
  target: ToolWriteTarget
  diff: string
  preview: string
  destructive: boolean
}

export type ToolWriteContext = {
  before?: Record<string, unknown> | null
  /** Values the write will store. The dialog diffs these against `before`. */
  after?: Record<string, unknown> | null
  path?: string | null
  label?: string | null
  /** Kind of the loaded object. The dialog uses this, not `args.kind`. */
  kind?: string | null
  /** A `run` tool: what the run does, from the loaded object, never the model's arguments. */
  runNote?: string | null
}

type Timer = { cancel: () => void }

export type ApprovalScheduler = (fn: () => void, ms: number) => Timer

const parameterKeys = new Set(['id', 'kind', 'fields', 'text', 'assigneeId', 'completedAt', 'fromId', 'toId', 'field'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The kind a write names: `kind`, else the id it writes (`fromId` for link_objects). Null when it names none yet. */
function writeTargetKind(args: Record<string, unknown>): ObjectKind | null {
  if (typeof args.kind === 'string' && isObjectKind(args.kind)) return args.kind
  const id = args.fromId ?? args.id
  return typeof id === 'string' ? objectKindForId(id) : null
}

/** A write whose kind can't be told denies every field it names (fail closed): an unresolved kind must not skip the policy. */
function isDeniedWriteField(kind: ObjectKind | null, key: string): boolean {
  return kind === null || !aiMayWriteField(kind, key)
}

/** A tool parameter that shares its name with a field (`completedAt`) is held to that field's policy; a name the kind has no field for is the tool's own (`assigneeId` for link_objects), which the tool checks itself. */
function isDeniedParameter(kind: ObjectKind | null, key: string): boolean {
  return kind !== null && key in kindFieldPolicy(kind) && !aiMayWriteField(kind, key)
}

/** create_object may still pass the fields a kind lists in `[chat] createFields` (the source's `originalFileName` and `mimeType`: attach_file and the sandbox store): the file name keeps its path check below. */
const isCreateFileName = (tool: ChatToolDefinition, kind: ObjectKind | null, key: string) => tool.name === 'create_object' && kind !== null && (kindChatPolicy(kind).chat?.createFields?.includes(key) ?? false)

function fileNameError(value: unknown): string | null {
  if (typeof value !== 'string') return 'fileName must be a string'
  if (/[\\/]|\.\./u.test(value) || value.trim() === '') return 'fileName must be a single file name'
  return null
}

/** A denied field, an argument the tool does not take, a path-shaped file name, a non-day completion, or a non-object `fields` value. Null when the write may be previewed. */
export function writeArgumentError(tool: ChatToolDefinition, args: Record<string, unknown>): string | null {
  if (tool.effect === 'read') return null
  const accepted = new Set(Object.keys(tool.inputSchema.properties ?? {}))
  // The sandbox bridge's attachment store names the stored file next to create_object's fields
  // (src/services/sandboxBridge.ts); it is checked as a single file name below.
  if (tool.name === 'create_object') accepted.add('fileName')
  if (tool.name === 'complete_task' && args.completedAt !== undefined) {
    if (typeof args.completedAt !== 'string' || !localDateFromKey(args.completedAt)) {
      return 'completedAt must be a calendar day (YYYY-MM-DD).'
    }
  }
  const kind = writeTargetKind(args)
  for (const [key, value] of Object.entries(args)) {
    if (parameterKeys.has(key)) {
      if (key !== 'id' && key !== 'kind' && key !== 'fields' && isDeniedParameter(kind, key)) return `${key} cannot be set by a chat tool`
      if (key === 'field' && typeof value === 'string' && (kind === null || isDeniedParameter(kind, value))) return `${value} cannot be set by a chat tool`
      if (key === 'field' && value === 'fileName') {
        const nameError = fileNameError(args.toId)
        if (nameError) return nameError
      }
      continue
    }
    if (key === 'fileName') {
      const nameError = fileNameError(value)
      if (nameError) return nameError
      // On create_object it is the sandbox store's own argument (the file's name), not a field of the kind.
      if (tool.name === 'create_object') continue
    }
    // A label, title or name next to the arguments would only change what the dialog shows.
    if (!accepted.has(key)) return `${tool.name} does not take a "${key}" argument`
    if (isDeniedWriteField(kind, key) && !isCreateFileName(tool, kind, key)) return `${key} cannot be set by a chat tool`
  }
  if (args.fields === undefined) return null
  if (!isPlainObject(args.fields)) return 'fields must be an object'
  for (const [key, value] of Object.entries(args.fields)) {
    if ((isDeniedWriteField(kind, key) && !isCreateFileName(tool, kind, key)) || key === 'id' || key === 'kind') return `${key} cannot be set by a chat tool`
    if (key === 'fileName' || (key === 'originalFileName' && isCreateFileName(tool, kind, key))) {
      const nameError = fileNameError(value)
      if (nameError) return nameError.replace('fileName', key)
    }
  }
  return null
}

/** Diff equality. `stableJsonValue` maps a top-level `undefined` to `null`; a missing field must stay distinct. */
function diffText(value: unknown): string {
  return value === undefined ? 'undefined' : stableJsonValue(value)
}

function formatValue(value: unknown): string {
  return value === undefined ? 'null' : stableJsonValue(value)
}

function diffLines(before: Record<string, unknown> | null, after: Record<string, unknown>): string {
  const keys = uniqueSorted([...Object.keys(before ?? {}), ...Object.keys(after)])
  const lines: string[] = []
  for (const key of keys) {
    const previous = before?.[key]
    const next = after[key]
    const same = diffText(previous) === diffText(next)
    if (same && before && key in before && key in after) continue
    if (before && key in before && !same) lines.push(`- ${key}: ${formatValue(previous)}`)
    if (key in after && !same) lines.push(`+ ${key}: ${formatValue(next)}`)
  }
  return lines.join('\n')
}

/**
 * The object's name on the dialog: the caller's `context.label`, which is the loaded object's
 * title (or, for a create, the name it will be given). Never the model's own `label`, `title`
 * or `name` arguments, so a write cannot be dressed up as a harmless one.
 */
function labelFrom(args: Record<string, unknown>, context: ToolWriteContext): string {
  if (context.label && context.label.trim()) return context.label.trim()
  if (typeof args.id === 'string') return args.id
  if (typeof args.fromId === 'string') return args.fromId
  return 'New object'
}

/** Field diff for the approval dialog. Read-only tools have no preview. */
export function buildToolWritePreview(tool: ChatToolDefinition, args: Record<string, unknown>, context: ToolWriteContext = {}): ToolWritePreview {
  const before = context.before ?? null
  const id = typeof args.id === 'string' ? args.id : typeof args.fromId === 'string' ? args.fromId : null
  const resolvedKind = tool.name === 'append_note'
    ? 'note'
    : tool.name === 'complete_task' || tool.name === 'reassign_task'
      ? 'task'
      : context.kind
        ?? (typeof args.kind === 'string' ? args.kind : null)
        ?? (typeof before?.kind === 'string' ? before.kind : null)
  let diff = ''
  if (tool.effect === 'delete') diff = `delete ${resolvedKind ?? 'object'} ${id ?? ''}`.trim()
  else if (tool.effect === 'append') diff = `+ append: ${formatValue(args.text ?? '')}`
  else if (tool.effect === 'link') {
    const field = typeof args.field === 'string' ? args.field : 'link'
    diff = diffLines(before, context.after ?? { [field]: args.toId ?? null })
  }
  else if (tool.name === 'complete_task') {
    diff = diffLines(before, context.after ?? { status: 'done', ...(args.completedAt !== undefined ? { completedAt: args.completedAt } : {}) })
  }
  else if (tool.name === 'reassign_task') {
    diff = diffLines(before, context.after ?? { assignees: [args.assigneeId ?? null] })
  }
  else if (tool.effect === 'create' || tool.effect === 'update') diff = diffLines(tool.effect === 'create' ? null : before, isPlainObject(args.fields) ? args.fields : {})
  else if (tool.effect === 'run') diff = context.runNote ?? ''
  const label = showBidiControls(labelFrom(args, context))
  diff = capShownText(showBidiControls(diff), chatToolApprovalDiffMaxChars)
  const target: ToolWriteTarget = { id, kind: resolvedKind, path: context.path ?? null, label }
  const preview = [tool.annotations.title, label, target.path ?? target.id ?? '', diff].filter((line) => line !== '').join('\n')
  return { tool: tool.name, title: tool.annotations.title, target, diff, preview, destructive: tool.annotations.destructiveHint }
}

/**
 * Missing-field marker. A stored string that contains U+0000 is prefixed before
 * the snapshot, so `stableJsonValue` cannot produce this marker from one of them.
 */
const absentPreviewField = '\u0000absent'
const storedNulPrefix = '\u0000/'

function snapshotPreviewValue(value: unknown): unknown {
  if (value === undefined) return absentPreviewField
  if (typeof value === 'string' && value.includes('\u0000')) return `${storedNulPrefix}${value}`
  return value
}

/**
 * Canonical preview fields. `stableJsonValue` drops keys whose value is `undefined`,
 * which made an all-missing before-map look like "no snapshot".
 * An empty map stays `'{}'`. An empty string stays an empty string.
 */
export function previewSnapshot(value: Record<string, unknown> | null | undefined): string | null {
  if (value == null) return null
  const encoded: Record<string, unknown> = {}
  for (const key of Object.keys(value)) encoded[key] = snapshotPreviewValue(value[key])
  return stableJsonValue(encoded)
}

/** What `submit` returns. The dialog renders this and nothing else about the write. */
export type ApprovalSubmitResult = {
  id: string
  preview: ToolWritePreview
  decision: Promise<ApprovalDecision>
  args: Record<string, unknown>
  delivery: ApprovalDelivery
  origin?: ApprovalOrigin
  /** Set for a queued unattended write so a decision can drop the persisted grant. */
  vaultRoot?: string
  owner?: string
}

type Slot = {
  toolName: string
  args: Record<string, unknown>
  argsJson: string
  /** Canonical preview fields shown on the dialog, when the submitter sent them. */
  beforeJson: string | null
  owner: string
  delivery: ApprovalDelivery
  origin?: ApprovalOrigin
  vaultRoot?: string
  preview: ToolWritePreview
  status: 'pending' | 'queued' | 'approved' | 'denied' | 'timed_out' | 'consumed'
  settle: (decision: ApprovalDecision) => void
  decision: Promise<ApprovalDecision>
  /** Started when the slot is first in line to be shown, so a dialog waiting behind another does not expire unseen (SJ3, D-SJ4). A queued write has none until it is approved. */
  timer: Timer | null
}

/**
 * In-memory approve, deny, and timeout gate. A grant is one tool name plus
 * its canonical arguments. It can be consumed once, by that id, and only
 * after approve. Deny, timeout, a finished run, and an unused approval timer
 * leave nothing to consume.
 */
export class ChatToolApprovalGate {
  private sequence = 0
  private readonly slots = new Map<string, Slot>()
  private readonly timeoutMs: number
  private readonly schedule: ApprovalScheduler

  constructor(options: { timeoutMs?: number; schedule?: ApprovalScheduler } = {}) {
    this.timeoutMs = options.timeoutMs ?? chatToolApprovalTimeoutMs
    this.schedule = options.schedule ?? defaultApprovalScheduler
  }

  submit(tool: ChatToolDefinition, args: Record<string, unknown>, context: ToolWriteContext = {}, owner = '', options: { delivery?: ApprovalDelivery; origin?: ApprovalOrigin; vaultRoot?: string } = {}): ApprovalSubmitResult {
    if (tool.annotations.readOnlyHint) throw new Error(`Read-only tool ${tool.name} does not use the approval gate`)
    const delivery = options.delivery ?? 'interactive'
    const preview = buildToolWritePreview(tool, args, context)
    this.sequence += 1
    const id = `apr_${this.sequence}`
    let settle: (decision: ApprovalDecision) => void = () => undefined
    const decision = new Promise<ApprovalDecision>((resolve) => {
      settle = resolve
    })
    const slot: Slot = {
      toolName: tool.name,
      args,
      argsJson: stableJsonValue(args),
      beforeJson: previewSnapshot(context.before),
      owner,
      delivery,
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.vaultRoot ? { vaultRoot: options.vaultRoot } : {}),
      preview,
      status: delivery === 'queued' ? 'queued' : 'pending',
      settle,
      decision,
      timer: null,
    }
    this.slots.set(id, slot)
    if (delivery === 'pregranted') {
      // The schedule already chose this scope. The grant is still single-use.
      slot.status = 'approved'
      slot.timer = this.schedule(() => this.expire(id), this.timeoutMs)
      slot.settle('approve')
    }
    // An interactive dialog (a chat's, or a coding agent's in that chat) waits until it is answered,
    // the run stops, or the agent gives up on the call: it has no expiry of its own.
    return this.result(id, slot)
  }

  /** A queued unattended write for this tool, these arguments, and this run. Another run does not share it. */
  findQueued(toolName: string, args: unknown, owner = ''): string | null {
    const argsJson = stableJsonValue(args)
    for (const [id, slot] of this.slots) {
      if (slot.status === 'queued' && slot.owner === owner && slot.toolName === toolName && slot.argsJson === argsJson) return id
    }
    return null
  }

  /** Queued writes of one run, in submit order. They have no timeout. */
  queuedFor(owner: string): ApprovalSubmitResult[] {
    if (!owner) return []
    const waiting: ApprovalSubmitResult[] = []
    for (const [id, slot] of this.slots) {
      if (slot.status === 'queued' && slot.owner === owner) waiting.push(this.result(id, slot))
    }
    return waiting
  }

  /** Records approve or deny. A late call after timeout does not grant. A queued write has no timeout to be late for. The approval timer keeps running until consume. */
  resolve(id: string, decision: 'approve' | 'deny'): void {
    const slot = this.slots.get(id)
    if (!slot || (slot.status !== 'pending' && slot.status !== 'queued')) return
    if (decision === 'deny') {
      this.drop(slot, id, 'deny')
      return
    }
    slot.status = 'approved'
    // An approved grant still lapses if nothing spends it within the timeout.
    slot.timer ??= this.schedule(() => this.expire(id), this.timeoutMs)
    slot.settle('approve')
  }

  /** A dialog still waiting on this tool, these arguments, this owner and this chat (no chat id matches only other no-chat requests). */
  findPending(toolName: string, args: unknown, owner = '', chatId?: string): { id: string; decision: Promise<ApprovalDecision> } | null {
    const argsJson = stableJsonValue(args)
    for (const [id, slot] of this.slots) {
      if (slot.status === 'pending' && slot.toolName === toolName && slot.argsJson === argsJson && slot.owner === owner && slot.origin?.chatId === chatId) return { id, decision: slot.decision }
    }
    return null
  }

  /** An approved grant for this tool, these arguments, this owner and this chat that has not been consumed. */
  findApproved(toolName: string, args: unknown, owner = '', chatId?: string): string | null {
    const argsJson = stableJsonValue(args)
    for (const [id, slot] of this.slots) {
      if (slot.status === 'approved' && slot.toolName === toolName && slot.argsJson === argsJson && slot.owner === owner && slot.origin?.chatId === chatId) return id
    }
    return null
  }

  /** Preview fields stored when this grant was submitted. Null when the dialog had none, or the slot is gone. */
  approvalBeforeJson(id: string): string | null {
    return this.slots.get(id)?.beforeJson ?? null
  }

  consume(id: string, toolName: string, args: unknown): boolean {
    const slot = this.slots.get(id)
    if (!slot || slot.status !== 'approved') return false
    if (slot.toolName !== toolName || slot.argsJson !== stableJsonValue(args)) return false
    slot.timer?.cancel()
    slot.status = 'consumed'
    this.slots.delete(id)
    return true
  }

  /** Drops one slot. A pending dialog settles as deny. An approved grant can no longer be consumed. */
  release(id: string): void {
    const slot = this.slots.get(id)
    if (!slot || slot.status === 'consumed') return
    this.drop(slot, id, 'deny')
  }

  /** Drops every unused grant opened for one coding-agent run. */
  releaseOwner(owner: string): void {
    if (!owner) return
    for (const [id, slot] of [...this.slots]) {
      // A queued unattended write outlives the run that asked for it.
      if (slot.owner === owner && slot.status !== 'queued') this.release(id)
    }
  }

  releaseAll(): void {
    for (const id of [...this.slots.keys()]) this.release(id)
  }

  /** The approval timer. Also drops an approved grant that was never consumed. */
  timeout(id: string): void {
    this.expire(id)
  }

  /** Drops a finished slot other than an approved grant that is waiting to be consumed. */
  releaseIfUnused(id: string): void {
    const slot = this.slots.get(id)
    if (!slot || slot.status === 'approved' || slot.status === 'consumed') return
    this.release(id)
  }

  private expire(id: string): void {
    const slot = this.slots.get(id)
    // Queued-until does not time out (B7). A timeout call on one is a no-op.
    if (!slot || slot.status === 'consumed' || slot.status === 'queued') return
    this.drop(slot, id, slot.status === 'pending' ? 'timeout' : 'deny')
  }

  private result(id: string, slot: Slot): ApprovalSubmitResult {
    return {
      id,
      preview: slot.preview,
      decision: slot.decision,
      args: slot.args,
      delivery: slot.delivery,
      ...(slot.origin ? { origin: slot.origin } : {}),
      ...(slot.vaultRoot ? { vaultRoot: slot.vaultRoot } : {}),
      ...(slot.owner ? { owner: slot.owner } : {}),
    }
  }

  private drop(slot: Slot, id: string, decision: ApprovalDecision): void {
    slot.timer?.cancel()
    // A queued write has no timeout, but Deny still has to settle it or the dialog stays up.
    const open = slot.status === 'pending' || slot.status === 'queued'
    slot.status = decision === 'timeout' ? 'timed_out' : 'denied'
    this.slots.delete(id)
    if (open) slot.settle(decision)
  }
}

export function defaultApprovalScheduler(fn: () => void, ms: number): Timer {
  const handle = setTimeout(fn, ms)
  return { cancel: () => clearTimeout(handle) }
}

/** True only when this id was approved for this tool and these arguments. A second call, or another tool, is false. */
export function consumeWriteApproval(gate: ChatToolApprovalGate, id: string, toolName: string, args: unknown): boolean {
  return gate.consume(id, toolName, args)
}
