import { mirrorStatusMapTargets } from '../domain/trackerMirror/mirrorLinks'
import type { MirrorLink } from '../domain/trackerMirror/mirrorTypes'
import type { TaskStatus } from '../domain/types'
import { compareText } from '../domain/appLocale'

/**
 * A link's mapping as one line of text per kind (docs/tracker-mirror.md
 * "Jira"): the status map (`Tracker status=new|open|done`, pairs separated
 * by commas or new lines; unlisted statuses follow the connector default —
 * the Jira status category) and, for Jira, team groups (`Poutine team=Jira
 * group`, stored as `options.teamGroups`). For GitLab the status map names labels
 * (`status::doing=open`; the key `opened` = an open issue without a status
 * label), plus the urgent label (`options.urgentLabel`) and whether the server
 * holds several assignees per issue (`options.multipleAssignees`, Premium).
 * Edited in TrackerMirrorMappingForm.
 */
type Parsed<T> = ({ ok: true } & T) | { ok: false; error: string }


function pairs(text: string): Array<{ raw: string; left: string; right: string } | { raw: string; left: null; right: null }> {
  return text.split(/[,\n]/u).map((raw) => raw.trim()).filter(Boolean).map((raw) => {
    const index = raw.indexOf('=')
    const left = index > 0 ? raw.slice(0, index).trim() : ''
    const right = index > 0 ? raw.slice(index + 1).trim() : ''
    return left && right ? { raw, left, right } : { raw, left: null, right: null }
  })
}

export function formatStatusMap(statusMap: MirrorLink['statusMap']): string {
  return Object.entries(statusMap ?? {}).sort(([a], [b]) => compareText(a, b)).map(([name, status]) => `${name}=${status}`).join(', ')
}

export function parseStatusMap(text: string): Parsed<{ statusMap: Record<string, TaskStatus> }> {
  const statusMap: Record<string, TaskStatus> = {}
  for (const pair of pairs(text)) {
    const status = pair.right?.toLowerCase() as TaskStatus | undefined
    if (!pair.left || !status || !mirrorStatusMapTargets.includes(status)) return { ok: false, error: `"${pair.raw}": the Poutine status must be new, open or done.` }
    statusMap[pair.left] = status
  }
  return { ok: true, statusMap }
}

export function formatTeamGroups(link: Pick<MirrorLink, 'options'>): string {
  const groups = link.options?.teamGroups
  return Array.isArray(groups) ? groups.join(', ') : ''
}

export function parseTeamGroups(text: string): Parsed<{ teamGroups: string[] }> {
  const teamGroups: string[] = []
  for (const pair of pairs(text)) {
    if (!pair.left || !pair.right) return { ok: false, error: `"${pair.raw}": write Poutine team=Jira group.` }
    teamGroups.push(`${pair.left}=${pair.right}`)
  }
  return { ok: true, teamGroups }
}

export type TrackerMirrorMapping = {
  statusMap: Record<string, TaskStatus>
  teamGroups?: string[]
  /** GitLab: the label that marks an urgent issue ('' = the default). */
  urgentLabel?: string
  /** GitLab: the server holds several assignees per issue. */
  multipleAssignees?: boolean
}

/** The link with this mapping; empty parts are removed from the link. */
export function linkWithMapping(link: MirrorLink, mapping: TrackerMirrorMapping): MirrorLink {
  const { statusMap: _statusMap, options, ...rest } = link
  const nextOptions: NonNullable<MirrorLink['options']> = { ...(options ?? {}) }
  if (mapping.teamGroups !== undefined) {
    if (mapping.teamGroups.length > 0) nextOptions.teamGroups = mapping.teamGroups
    else delete nextOptions.teamGroups
  }
  if (mapping.urgentLabel !== undefined) {
    if (mapping.urgentLabel.trim()) nextOptions.urgentLabel = mapping.urgentLabel.trim()
    else delete nextOptions.urgentLabel
  }
  if (mapping.multipleAssignees !== undefined) {
    if (mapping.multipleAssignees) nextOptions.multipleAssignees = true
    else delete nextOptions.multipleAssignees
  }
  return {
    ...rest,
    ...(Object.keys(mapping.statusMap).length > 0 ? { statusMap: mapping.statusMap } : {}),
    ...(Object.keys(nextOptions).length > 0 ? { options: nextOptions } : {}),
  }
}
