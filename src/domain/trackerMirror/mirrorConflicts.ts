import { poutineFieldKey } from './mirrorPoutineFields'
import type { MirrorClashConflict } from './mirrorClashConflict'
import type { MirrorFieldName, MirrorLink, TrackerKind } from './mirrorTypes'

export type { MirrorClashConflict }

/** Poutine-representation value of one field (assignees as person/team ids). */
export type MirrorPoutineFieldValue = string | boolean | string[] | null | undefined

const trackerLabels: Record<TrackerKind, string> = { jira: 'Jira', asana: 'Asana', gitlab: 'GitLab', mock: 'Mock tracker' }

export function trackerLabel(tracker: TrackerKind): string {
  return trackerLabels[tracker]
}

function mirrorLinkSourceLabel(link: Pick<MirrorLink, 'tracker' | 'siteUrl'>): string {
  let host = link.siteUrl
  try {
    host = new URL(link.siteUrl).host
  } catch {
    // best-effort: a site URL that does not parse keeps the raw text
  }
  return `${trackerLabel(link.tracker)} (${host})`
}

export function mirrorConflictId(linkId: string, taskId: string, field: MirrorFieldName): string {
  return `tracker-mirror:${linkId}:${taskId}:${poutineFieldKey(field)}`
}

export function isMirrorConflictId(id: string): boolean {
  return id.startsWith('tracker-mirror:')
}

function mirrorConflictCopyPath(linkId: string, taskId: string, field: MirrorFieldName): string {
  return `.poutine/sync/conflicts/tracker-mirror_${linkId}_${taskId}_${poutineFieldKey(field)}.json`
}

function mirrorTomlLiteral(field: MirrorFieldName, value: MirrorPoutineFieldValue): string | undefined {
  if (value === undefined || value === null) return undefined
  if (Array.isArray(value)) return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (field === 'dueDate') return value
  return JSON.stringify(value)
}

export function buildMirrorClashConflict(input: {
  link: Pick<MirrorLink, 'id' | 'tracker' | 'siteUrl'>
  taskId: string
  field: MirrorFieldName
  base: MirrorPoutineFieldValue
  local: MirrorPoutineFieldValue
  remote: MirrorPoutineFieldValue
  detectedAt: Date
}): MirrorClashConflict {
  const id = mirrorConflictId(input.link.id, input.taskId, input.field)
  const copyPath = mirrorConflictCopyPath(input.link.id, input.taskId, input.field)
  const objectPath = `task/${input.taskId}.toml`
  const key = poutineFieldKey(input.field)
  const baseValue = mirrorTomlLiteral(input.field, input.base)
  const localValue = mirrorTomlLiteral(input.field, input.local)
  const remoteValue = mirrorTomlLiteral(input.field, input.remote)
  return {
    id,
    copyPath,
    entry: {
      id,
      objectPath,
      objectType: 'task',
      device: mirrorLinkSourceLabel(input.link),
      autoMergedFields: [],
      pendingFields: [key],
      conflictCopyPath: copyPath,
      lifecycle: 'temporary',
      detectedAt: input.detectedAt.toISOString(),
    },
    record: {
      id,
      path: objectPath,
      objectType: 'task',
      field: key,
      ...(baseValue !== undefined ? { baseValue } : {}),
      ...(localValue !== undefined ? { localValue } : {}),
      ...(remoteValue !== undefined ? { remoteValue } : {}),
    },
  }
}
