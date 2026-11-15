import type { ApprovalOrigin, ToolWriteContext } from './chatToolApproval'

/** Device-local file of writes a schedule queued until 08:00. Gitignored under `.poutine/`. */
export const queuedWriteGrantsRelativePath = '.poutine/queued-approvals.json'

export const queuedWriteGrantsFormat = 'poutine.queued-writes.v1'

/** One unattended write waiting for the morning dialog. `dueAt` is the epoch ms of that 08:00. */
export type QueuedWriteGrant = {
  vaultRoot: string
  owner: string
  tool: string
  args: Record<string, unknown>
  context: ToolWriteContext
  origin?: ApprovalOrigin
  dueAt: number
  routineId: string
  routineName: string
  label: string
}

/** The morning dialog for one run: every write it queued, at the earliest 08:00 among them. */
export type QueuedWriteGrantGroup = {
  vaultRoot: string
  owner: string
  routineId: string
  routineName: string
  labels: string[]
  dueAt: number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function contextFrom(value: unknown): ToolWriteContext {
  if (!isPlainObject(value)) return {}
  const context: ToolWriteContext = {}
  if (value.before === null || isPlainObject(value.before)) context.before = (value.before ?? null)
  if (isPlainObject(value.after)) context.after = value.after
  if (typeof value.path === 'string' || value.path === null) context.path = value.path
  if (typeof value.label === 'string' || value.label === null) context.label = value.label
  if (typeof value.kind === 'string' || value.kind === null) context.kind = value.kind
  return context
}

function originFrom(value: unknown): ApprovalOrigin | undefined {
  if (!isPlainObject(value)) return undefined
  const source = value.source
  if (source !== 'chat' && source !== 'routine' && source !== 'agent') return undefined
  const origin: ApprovalOrigin = { source }
  if (typeof value.routineName === 'string') origin.routineName = value.routineName
  if (typeof value.runId === 'string') origin.runId = value.runId
  return origin
}

function grantFrom(value: unknown): QueuedWriteGrant | null {
  if (!isPlainObject(value)) return null
  if (typeof value.vaultRoot !== 'string' || typeof value.owner !== 'string' || typeof value.tool !== 'string') return null
  if (!isPlainObject(value.args) || typeof value.label !== 'string' || typeof value.dueAt !== 'number' || !Number.isFinite(value.dueAt)) return null
  if (typeof value.routineId !== 'string' || typeof value.routineName !== 'string') return null
  const grant: QueuedWriteGrant = {
    vaultRoot: value.vaultRoot,
    owner: value.owner,
    tool: value.tool,
    args: value.args,
    context: contextFrom(value.context),
    dueAt: value.dueAt,
    routineId: value.routineId,
    routineName: value.routineName,
    label: value.label,
  }
  const origin = originFrom(value.origin)
  if (origin) grant.origin = origin
  return grant
}

/**
 * Grants in `text`, or null when the file is not this format (a caller must not overwrite it).
 * A grant entry that is not a write is skipped. An empty file is null, not an empty list:
 * absence is the caller's `null` read.
 */
export function parseQueuedWriteGrants(text: string): QueuedWriteGrant[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // best-effort: text that is not a grant record is not a grant
    return null
  }
  if (!isPlainObject(parsed) || parsed.format !== queuedWriteGrantsFormat || !Array.isArray(parsed.grants)) return null
  const grants: QueuedWriteGrant[] = []
  for (const item of parsed.grants) {
    const grant = grantFrom(item)
    if (grant) grants.push(grant)
  }
  return grants
}

export function serializeQueuedWriteGrants(grants: readonly QueuedWriteGrant[]): string {
  return `${JSON.stringify({ format: queuedWriteGrantsFormat, grants })}\n`
}

export function groupQueuedWriteGrants(grants: readonly QueuedWriteGrant[]): QueuedWriteGrantGroup[] {
  const groups = new Map<string, QueuedWriteGrantGroup>()
  for (const grant of grants) {
    const key = `${grant.vaultRoot}\u0000${grant.owner}`
    const existing = groups.get(key)
    if (!existing) {
      groups.set(key, {
        vaultRoot: grant.vaultRoot,
        owner: grant.owner,
        routineId: grant.routineId,
        routineName: grant.routineName,
        labels: [grant.label],
        dueAt: grant.dueAt,
      })
      continue
    }
    existing.labels.push(grant.label)
    if (grant.dueAt < existing.dueAt) existing.dueAt = grant.dueAt
  }
  return [...groups.values()]
}
