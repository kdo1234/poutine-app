// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MirrorLink } from '../domain/trackerMirror/mirrorTypes'
import { formatStatusMap, formatTeamGroups, linkWithMapping, parseStatusMap, parseTeamGroups } from './trackerMirrorMappingModel'

const link: MirrorLink = {
  id: 'mirror_jira',
  tracker: 'jira',
  siteUrl: 'https://acme.atlassian.net',
  external: { projectKey: 'ED' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  createdAt: '2026-09-01T00:00:00Z',
}

describe('tracker mirror mapping text', () => {
  it('formats and parses a status map', () => {
    expect(formatStatusMap({ 'Waiting for vendor': 'new', 'In Review': 'done' })).toBe('In Review=done, Waiting for vendor=new')
    expect(formatStatusMap(undefined)).toBe('')
    expect(parseStatusMap(' In Review = Done ,\nBlocked=new,, ')).toEqual({ ok: true, statusMap: { 'In Review': 'done', Blocked: 'new' } })
    expect(parseStatusMap('')).toEqual({ ok: true, statusMap: {} })
    expect(parseStatusMap('In Review=finished')).toEqual({ ok: false, error: '"In Review=finished": the Poutine status must be new, open or done.' })
    expect(parseStatusMap('=done')).toMatchObject({ ok: false })
    // S27: only the scheduler skips an occurrence; no tracker status maps to it.
    expect(parseStatusMap("Won't do=skipped")).toMatchObject({ ok: false })
  })

  it('formats and parses Jira team groups', () => {
    expect(formatTeamGroups({ ...link, options: { teamGroups: ['Platform=platform-devs', 'Web=web'] } })).toBe('Platform=platform-devs, Web=web')
    expect(parseTeamGroups('Platform = platform-devs\nWeb=web')).toEqual({ ok: true, teamGroups: ['Platform=platform-devs', 'Web=web'] })
    expect(parseTeamGroups('Platform')).toEqual({ ok: false, error: '"Platform": write Poutine team=Jira group.' })
  })

  it('applies a mapping to a link, dropping empty parts', () => {
    const mapped = linkWithMapping({ ...link, options: { urgentPriority: 'Highest' } }, { statusMap: { Blocked: 'new' }, teamGroups: ['Platform=platform-devs'] })
    expect(mapped).toMatchObject({ statusMap: { Blocked: 'new' }, options: { urgentPriority: 'Highest', teamGroups: ['Platform=platform-devs'] } })
    const cleared = linkWithMapping(mapped, { statusMap: {}, teamGroups: [] })
    expect(cleared).not.toHaveProperty('statusMap')
    expect(cleared.options).toEqual({ urgentPriority: 'Highest' })
    expect(linkWithMapping(link, { statusMap: {} })).toEqual(link)
  })

  it('stores the GitLab urgent label and multiple-assignee switch in the link options', () => {
    const gitlab: MirrorLink = { ...link, tracker: 'gitlab', options: { projectPath: 'garden/tasks' } }
    const mapped = linkWithMapping(gitlab, { statusMap: { 'workflow::doing': 'open' }, urgentLabel: ' priority::urgent ', multipleAssignees: true })
    expect(mapped).toMatchObject({ statusMap: { 'workflow::doing': 'open' }, options: { projectPath: 'garden/tasks', urgentLabel: 'priority::urgent', multipleAssignees: true } })
    expect(linkWithMapping(mapped, { statusMap: {}, urgentLabel: '', multipleAssignees: false }).options).toEqual({ projectPath: 'garden/tasks' })
  })
})
