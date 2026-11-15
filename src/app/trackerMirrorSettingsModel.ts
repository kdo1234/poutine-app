import { urlOriginAndPath } from '../domain/baseUrl'
import { trackerLabel } from '../domain/trackerMirror/mirrorConflicts'
import { createMirrorLinkId, mirrorLinkScopeConflict } from '../domain/trackerMirror/mirrorLinks'
import type { MirrorLink, MirrorRunCounts, MirrorRunSummary, TrackerKind } from '../domain/trackerMirror/mirrorTypes'
import type { TrackerMirrorDeviceState } from '../services/trackerMirror/trackerMirrorService'
import { trimLeadingSlashes, trimTrailingSlashes } from '../domain/trailingTrim'

/**
 * Wording for the Tracker mirror settings section (docs/ui-component-strategy.md
 * "Tracker Mirror (Jira / Asana / GitLab) Settings"): one row per link plus the run
 * log lines, and the add-link draft validation.
 */
export type TrackerMirrorRowModel = {
  id: string
  title: string
  pills: string[]
  meta: string
  tone: 'ok' | 'error' | 'idle'
  error?: string
  itemErrors: string[]
  runsHere: boolean
  canSyncNow: boolean
}

type TimeFormatter = (epochMs: number) => string

const defaultFormatTime: TimeFormatter = (epochMs) => new Date(epochMs).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

export function mirrorCountsText(counts: MirrorRunCounts): string {
  const parts = [
    [counts.createdLocal + counts.createdRemote, 'created'],
    [counts.updatedLocal + counts.updatedRemote, 'updated'],
    [counts.archivedLocal + counts.archivedRemote, 'archived'],
  ] as const
  const text = parts.filter(([count]) => count > 0).map(([count, word]) => `${count} ${word}`)
  if (counts.conflicts > 0) text.push(plural(counts.conflicts, 'conflict'))
  return text.length ? text.join(' · ') : 'no changes'
}

/** One link's row. Every member's device with a token for the link's site mirrors it with that
 *  person's own token (docs/shared-vaults-design.md); `tokenSaved` false: this device has none
 *  yet (null or absent while it is being checked). */
export function trackerMirrorRowModel(input: {
  link: MirrorLink
  projectName?: string
  tokenSaved?: boolean | null
  state?: TrackerMirrorDeviceState
  formatTime?: TimeFormatter
}): TrackerMirrorRowModel {
  const { link, state } = input
  const formatTime = input.formatTime ?? defaultFormatTime
  const runsHere = input.tokenSaved !== false
  const summary = state?.lastSummary
  const title = `${input.projectName || link.poutineProjectId} ↔ ${trackerLabel(link.tracker)} ${link.external.projectName ? `${link.external.projectName} (${link.external.projectKey})` : link.external.projectKey}`
  let status: string
  let tone: TrackerMirrorRowModel['tone'] = 'idle'
  if (!link.enabled) status = 'Paused'
  else if (!runsHere) status = 'Needs your token'
  else if (!summary) status = 'Not run yet'
  else if (summary.error) {
    status = 'Error'
    tone = 'error'
  } else {
    status = 'Up to date'
    tone = 'ok'
  }
  const pills = [status]
  const openConflicts = runsHere ? summary?.openConflicts ?? 0 : 0
  if (openConflicts > 0) pills.push(plural(openConflicts, 'conflict'))
  const meta = !runsHere
    ? 'Save your own token below to mirror this link from this device.'
    : state?.lastRunAt !== undefined && summary
      ? `Last run ${formatTime(state.lastRunAt)} · ${mirrorCountsText(summary.counts)}`
      : 'Waiting for the first run.'
  return {
    id: link.id,
    title,
    pills,
    meta,
    tone,
    ...(runsHere && summary?.error ? { error: summary.error } : {}),
    itemErrors: runsHere ? summary?.itemErrors ?? [] : [],
    runsHere,
    canSyncNow: runsHere && link.enabled,
  }
}

export function trackerMirrorRunLine(summary: MirrorRunSummary, formatTime: (iso: string) => string = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })): string {
  const parts = [formatTime(summary.startedAt)]
  if (summary.full) parts.push('full sync')
  if (summary.error) parts.push(summary.error)
  else parts.push(mirrorCountsText(summary.counts))
  if (summary.itemErrors.length > 0) parts.push(plural(summary.itemErrors.length, 'item problem'))
  return parts.join(' · ')
}

export type TrackerLinkDraft = {
  tracker: TrackerKind
  siteUrl: string
  projectKey: string
  jql: string
  /** GitLab only: `labels=a,b; milestone=v1; search=text` (optional). */
  filter?: string
  poutineProjectId: string
}

/** The add-link form's placeholders for a tracker. */
export function trackerProjectFieldHint(tracker: TrackerKind): { address: string; project: string; token: string } {
  if (tracker === 'asana') return { address: 'https://app.asana.com', project: 'Asana project id or link', token: 'Access token (stored only on this device)' }
  if (tracker === 'gitlab') return { address: 'https://gitlab.your-company.com', project: 'group/project, its id, or the project link', token: 'Personal access token, api scope (stored only on this device)' }
  return { address: 'https://your-site.atlassian.net', project: 'Project key, e.g. ABC', token: 'Access token (stored only on this device)' }
}

/** Trackers whose people are mapped to Poutine people by hand (Settings → People): their
 *  users carry no email a non-admin can see (the connector's `unknownAccounts: 'mapping'`). */
export function trackerNeedsPeopleMapping(tracker: TrackerKind): boolean {
  return tracker === 'gitlab'
}

/** Asana's API host — the address every Asana link uses. */
const asanaSiteUrl = 'https://app.asana.com'

/** An Asana project gid, typed or pasted as a project link (classic
 *  `/0/<project>/…` or current `/1/<workspace>/project/<project>/…`). */
function asanaProjectGidFromInput(input: string): string | null {
  const text = input.trim()
  if (/^\d+$/u.test(text)) return text
  let path: string
  try {
    path = new URL(text).pathname
  } catch {
    // best-effort: text that is not a URL is not a project
    return null
  }
  return /\/project\/(\d+)(?:\/|$)/u.exec(path)?.[1] ?? /^\/0\/(\d+)(?:\/|$)/u.exec(path)?.[1] ?? null
}

/** The project as a link names it: a numeric id, a `group/project` path, or a pasted project URL. */
export function gitlabProjectFromInput(input: string): { project: string; siteUrl?: string } | null {
  const text = input.trim()
  if (!text) return null
  if (/^\d+$/u.test(text)) return { project: text }
  let url: URL | null
  try {
    url = /^https?:\/\//iu.test(text) ? new URL(text) : null
  } catch {
    // best-effort: text that is not an http URL is not a project
    return null
  }
  if (!url) {
    const path = trimLeadingSlashes(trimTrailingSlashes(text))
    return /^[\w.-]+(\/[\w.-]+)+$/u.test(path) ? { project: path } : null
  }
  // https://host/group/sub/project[/-/issues…]; a GitLab under a relative path needs the address typed.
  const path = trimLeadingSlashes(trimTrailingSlashes(url.pathname.split('/-/')[0] ?? '')).replace(/\.git$/u, '')
  return /^[\w.-]+(\/[\w.-]+)+$/u.test(path) ? { project: path, siteUrl: url.origin } : null
}

/** A GitLab link filter typed as `labels=a,b; milestone=v1; search=text` → link options. */
export function parseGitLabFilter(text: string): { ok: true; options: Record<string, string> } | { ok: false; error: string } {
  const keys: Record<string, string> = { labels: 'filterLabels', label: 'filterLabels', milestone: 'filterMilestone', search: 'filterSearch' }
  const options: Record<string, string> = {}
  for (const part of text.split(';').map((entry) => entry.trim()).filter(Boolean)) {
    const index = part.indexOf('=')
    const key = index > 0 ? keys[part.slice(0, index).trim().toLowerCase()] : undefined
    const value = index > 0 ? part.slice(index + 1).trim() : ''
    if (!key || !value) return { ok: false, error: `"${part}": write labels=a,b; milestone=title; search=text.` }
    options[key] = key === 'filterLabels' ? value.split(',').map((label) => label.trim()).filter(Boolean).join(',') : value
  }
  return { ok: true, options }
}

/** The filter of a GitLab link, as the add-link form shows it. */
export function formatGitLabFilter(link: Pick<MirrorLink, 'options'>): string {
  const parts: string[] = []
  const value = (key: string) => (typeof link.options?.[key] === 'string' ? String(link.options[key]) : '')
  if (value('filterLabels')) parts.push(`labels=${value('filterLabels')}`)
  if (value('filterMilestone')) parts.push(`milestone=${value('filterMilestone')}`)
  if (value('filterSearch')) parts.push(`search=${value('filterSearch')}`)
  return parts.join('; ')
}

/** Why `candidate` can't be added next to `links` (another link mirrors the same tracker
 *  project — each would adopt the other's tasks), or null. */
export function trackerLinkScopeError(links: readonly MirrorLink[], candidate: MirrorLink): string | null {
  const existing = mirrorLinkScopeConflict(links, candidate)
  if (!existing) return null
  const project = existing.external.projectName ?? existing.external.projectKey
  return `This vault already mirrors the ${trackerLabel(candidate.tracker)} project ${project}. One tracker project mirrors into one Poutine project: to mirror it somewhere else, unlink it first (its tasks then move into the new project on the next sync).`
}

/** The draft field a validation error belongs to (A11-14: the message is tied to it and it gets focus). */
export type TrackerLinkDraftField = 'siteUrl' | 'projectKey' | 'filter' | 'poutineProjectId'

export function trackerLinkFromDraft(draft: TrackerLinkDraft, options: { now: Date; newId?: () => string }): { ok: true; link: MirrorLink } | { ok: false; error: string; field: TrackerLinkDraftField } {
  const gitlabProject = draft.tracker === 'gitlab' ? gitlabProjectFromInput(draft.projectKey) : null
  const siteText = draft.siteUrl.trim() || (draft.tracker === 'asana' ? asanaSiteUrl : gitlabProject?.siteUrl ?? '')
  let siteUrl = ''
  try {
    const url = new URL(siteText)
    if (url.protocol === 'https:' || url.protocol === 'http:') siteUrl = urlOriginAndPath(url)
  } catch {
    siteUrl = ''
  }
  if (!siteUrl) return { ok: false, error: 'Enter the tracker address, e.g. https://your-site.atlassian.net.', field: 'siteUrl' }
  let projectKey = draft.projectKey.trim()
  if (!projectKey) return { ok: false, error: `Enter the ${trackerLabel(draft.tracker)} project to mirror.`, field: 'projectKey' }
  if (draft.tracker === 'asana') {
    const gid = asanaProjectGidFromInput(projectKey)
    if (!gid) return { ok: false, error: 'Enter the Asana project id or paste the Asana project link.', field: 'projectKey' }
    projectKey = gid
  }
  let linkOptions: Record<string, string> = {}
  if (draft.tracker === 'gitlab') {
    if (!gitlabProject) return { ok: false, error: 'Enter the GitLab project as group/project, its numeric id, or paste the project link.', field: 'projectKey' }
    projectKey = gitlabProject.project
    const filter = parseGitLabFilter(draft.filter ?? '')
    if (!filter.ok) return { ...filter, field: 'filter' }
    linkOptions = filter.options
  }
  if (!draft.poutineProjectId) return { ok: false, error: 'Choose the Poutine project to mirror into.', field: 'poutineProjectId' }
  const jql = draft.tracker === 'jira' ? draft.jql.trim() : ''
  return {
    ok: true,
    link: {
      id: (options.newId ?? createMirrorLinkId)(),
      tracker: draft.tracker,
      siteUrl,
      external: { projectKey, ...(jql ? { jql } : {}) },
      poutineProjectId: draft.poutineProjectId,
      enabled: true,
      ...(Object.keys(linkOptions).length > 0 ? { options: linkOptions } : {}),
      createdAt: options.now.toISOString(),
    },
  }
}

/** Decision 8 (docs/shared-vaults-design.md): a new link starts from the vault's own git remote
 *  when that is an HTTP(S) project address, as a pasted project link (`gitlabProjectFromInput`
 *  reads the site and the project path from it). */
export function trackerLinkDraftFromRemote(remoteUrl: string | undefined): Pick<TrackerLinkDraft, 'tracker' | 'projectKey'> | null {
  const trimmed = remoteUrl?.trim() ?? ''
  if (!/^https?:\/\//iu.test(trimmed)) return null
  const projectLink = trimTrailingSlashes(trimmed).replace(/\.git$/u, '')
  return gitlabProjectFromInput(projectLink) ? { tracker: 'gitlab', projectKey: projectLink } : null
}
