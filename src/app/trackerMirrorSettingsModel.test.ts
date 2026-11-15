// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { emptyMirrorRunCounts, type MirrorLink, type MirrorRunSummary } from '../domain/trackerMirror/mirrorTypes'
import { mirrorLinkShadowedBy } from '../domain/trackerMirror/mirrorLinks'
import { formatGitLabFilter, gitlabProjectFromInput, mirrorCountsText, parseGitLabFilter, trackerLinkFromDraft, trackerLinkScopeError, trackerMirrorRowModel, trackerMirrorRunLine, trackerNeedsPeopleMapping, trackerLinkDraftFromRemote } from './trackerMirrorSettingsModel'


const link: MirrorLink = {
  id: 'mirror_one',
  tracker: 'jira',
  siteUrl: 'https://acme.atlassian.net',
  external: { projectKey: 'ABC' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  createdAt: '2026-09-01T00:00:00Z',
}

function summary(overrides: Partial<MirrorRunSummary> = {}): MirrorRunSummary {
  return { linkId: 'mirror_one', startedAt: '2026-09-27T10:00:00Z', finishedAt: '2026-09-27T10:00:02Z', full: true, counts: emptyMirrorRunCounts(), openConflicts: 0, itemErrors: [], ...overrides }
}

describe('trackerMirrorRowModel', () => {
  it('describes a healthy link this device mirrors with its token', () => {
    const row = trackerMirrorRowModel({
      link,
      projectName: 'Launch',
      tokenSaved: true,
      state: { failures: 0, lastRunAt: Date.parse('2026-09-27T10:00:02Z'), lastSummary: summary({ counts: { ...emptyMirrorRunCounts(), createdLocal: 2, updatedRemote: 1 }, openConflicts: 1 }) },
      formatTime: () => '10:00',
    })
    expect(row).toMatchObject({
      title: 'Launch ↔ Jira ABC',
      pills: ['Up to date', '1 conflict'],
      meta: 'Last run 10:00 · 2 created · 1 updated',
      runsHere: true,
      canSyncNow: true,
      tone: 'ok',
    })
  })

  it('asks for this person\'s own token when this device has none', () => {
    const row = trackerMirrorRowModel({ link, tokenSaved: false, formatTime: () => '' })
    expect(row).toMatchObject({ pills: ['Needs your token'], meta: 'Save your own token below to mirror this link from this device.', runsHere: false, canSyncNow: false })
  })

  it('shows errors and pauses', () => {
    const failing = trackerMirrorRowModel({ link, tokenSaved: true, state: { failures: 2, lastRunAt: 1, lastSummary: summary({ error: 'The tracker refused the credentials (401): no', errorCode: 'auth', itemErrors: ['ABC-1: bad'] }) }, formatTime: () => '09:00' })
    expect(failing).toMatchObject({ tone: 'error', pills: ['Error'], error: 'The tracker refused the credentials (401): no', itemErrors: ['ABC-1: bad'] })
    expect(trackerMirrorRowModel({ link: { ...link, enabled: false }, tokenSaved: true, formatTime: () => '' })).toMatchObject({ pills: ['Paused'], canSyncNow: false, tone: 'idle' })
    expect(trackerMirrorRowModel({ link, formatTime: () => '' }).pills[0]).toBe('Not run yet')
  })
})

describe('trackerLinkDraftFromRemote (decision 8)', () => {
  it('starts a GitLab link from the vault\'s own remote', () => {
    expect(trackerLinkDraftFromRemote('https://gitlab.example.com/poutine-test/team.git')).toEqual({ tracker: 'gitlab', projectKey: 'https://gitlab.example.com/poutine-test/team' })
    expect(gitlabProjectFromInput('https://gitlab.example.com/poutine-test/team')).toEqual({ project: 'poutine-test/team', siteUrl: 'https://gitlab.example.com' })
  })

  it('has no default for a local path or no remote', () => {
    expect(trackerLinkDraftFromRemote('/Volumes/NAS/vault.git')).toBeNull()
    expect(trackerLinkDraftFromRemote(undefined)).toBeNull()
  })
})

describe('run log wording', () => {
  it('summarizes counts and runs', () => {
    expect(mirrorCountsText(emptyMirrorRunCounts())).toBe('no changes')
    expect(mirrorCountsText({ ...emptyMirrorRunCounts(), createdRemote: 1, archivedLocal: 1, conflicts: 2 })).toBe('1 created · 1 archived · 2 conflicts')
    expect(trackerMirrorRunLine(summary({ error: 'offline' }), () => '10:00')).toBe('10:00 · full sync · offline')
    expect(trackerMirrorRunLine(summary({ full: false, counts: { ...emptyMirrorRunCounts(), updatedLocal: 3 } }), () => '10:05')).toBe('10:05 · 3 updated')
  })
})

describe('trackerLinkScopeError', () => {
  it('refuses a second link to the same tracker project, whatever its filter or Poutine project', () => {
    const second: MirrorLink = { ...link, id: 'mirror_two', siteUrl: 'https://ACME.atlassian.net/', external: { projectKey: 'abc', jql: 'labels = other' }, poutineProjectId: 'project_beta' }
    expect(trackerLinkScopeError([link], second)).toMatch(/already mirrors the Jira project ABC/)
    expect(trackerLinkScopeError([link], { ...second, external: { projectKey: 'XYZ' } })).toBeNull()
    expect(trackerLinkScopeError([link], { ...second, siteUrl: 'https://other.atlassian.net' })).toBeNull()
    expect(trackerLinkScopeError([link], link)).toBeNull()
  })

  it('lets only the first of two links a vault already has on one project run', () => {
    const later: MirrorLink = { ...link, id: 'mirror_two', poutineProjectId: 'project_beta', createdAt: '2026-09-02T00:00:00Z' }
    expect(mirrorLinkShadowedBy([link, later], later)?.id).toBe('mirror_one')
    expect(mirrorLinkShadowedBy([link, later], link)).toBeNull()
  })
})

describe('trackerLinkFromDraft', () => {
  const draft = { tracker: 'jira' as const, siteUrl: ' https://acme.atlassian.net/ ', projectKey: ' ABC ', jql: ' labels = x ', poutineProjectId: 'project_alpha' }

  it('builds a link with a fresh id', () => {
    const result = trackerLinkFromDraft(draft, { now: new Date('2026-09-27T10:00:00Z'), newId: () => 'mirror_new' })
    expect(result).toEqual({ ok: true, link: { id: 'mirror_new', tracker: 'jira', siteUrl: 'https://acme.atlassian.net', external: { projectKey: 'ABC', jql: 'labels = x' }, poutineProjectId: 'project_alpha', enabled: true, createdAt: '2026-09-27T10:00:00.000Z' } })
  })

  it('refuses incomplete drafts with a reason', () => {
    const options = { now: new Date(), newId: () => 'mirror_new' }
    expect(trackerLinkFromDraft({ ...draft, siteUrl: 'acme' }, options)).toMatchObject({ ok: false, error: expect.stringMatching(/address/u) as unknown })
    expect(trackerLinkFromDraft({ ...draft, projectKey: '' }, options)).toMatchObject({ ok: false })
    expect(trackerLinkFromDraft({ ...draft, poutineProjectId: '' }, options)).toMatchObject({ ok: false, error: expect.stringMatching(/Poutine project/u) as unknown })
    expect(trackerLinkFromDraft({ ...draft }, options)).toMatchObject({ ok: true })
    const asana = trackerLinkFromDraft({ ...draft, tracker: 'asana', projectKey: '1204000000000001' }, options)
    expect(asana.ok && asana.link.external.jql).toBeUndefined()
  })

  it('defaults the Asana address and accepts a pasted Asana project link', () => {
    const options = { now: new Date(), newId: () => 'mirror_new' }
    const asana = { ...draft, tracker: 'asana' as const, siteUrl: ' ', jql: '' }
    expect(trackerLinkFromDraft({ ...asana, projectKey: '1204000000000001' }, options)).toMatchObject({ ok: true, link: { siteUrl: 'https://app.asana.com', external: { projectKey: '1204000000000001' } } })
    expect(trackerLinkFromDraft({ ...asana, projectKey: 'https://app.asana.com/0/1204000000000001/list' }, options)).toMatchObject({ ok: true, link: { external: { projectKey: '1204000000000001' } } })
    expect(trackerLinkFromDraft({ ...asana, projectKey: 'https://app.asana.com/1/1203000000000001/project/1204000000000002/board' }, options)).toMatchObject({ ok: true, link: { external: { projectKey: '1204000000000002' } } })
    expect(trackerLinkFromDraft({ ...asana, projectKey: 'Website relaunch' }, options)).toMatchObject({ ok: false, error: expect.stringMatching(/Asana project/u) as unknown })
    expect(trackerLinkFromDraft({ ...draft, siteUrl: '' }, options)).toMatchObject({ ok: false })
  })
})

describe('GitLab links', () => {
  const options = { now: new Date('2026-10-17T10:00:00Z'), newId: () => 'mirror_new' }
  const draft = { tracker: 'gitlab' as const, siteUrl: '', projectKey: '', jql: 'ignored', filter: '', poutineProjectId: 'project_alpha' }

  it('reads the project as an id, a group/project path or a pasted project link (whose host becomes the address)', () => {
    expect(gitlabProjectFromInput('42')).toEqual({ project: '42' })
    expect(gitlabProjectFromInput('group/sub/project')).toEqual({ project: 'group/sub/project' })
    expect(gitlabProjectFromInput('https://gitlab.corp.example/group/project/-/issues')).toEqual({ project: 'group/project', siteUrl: 'https://gitlab.corp.example' })
    expect(gitlabProjectFromInput('nonsense')).toBeNull()
    expect(trackerLinkFromDraft({ ...draft, projectKey: 'https://gitlab.corp.example/garden/tasks/-/issues' }, options)).toMatchObject({
      ok: true,
      link: { tracker: 'gitlab', siteUrl: 'https://gitlab.corp.example', external: { projectKey: 'garden/tasks' } },
    })
    const typed = trackerLinkFromDraft({ ...draft, siteUrl: 'https://code.corp.example/gitlab', projectKey: '42' }, options)
    expect(typed).toMatchObject({ ok: true, link: { siteUrl: 'https://code.corp.example/gitlab', external: { projectKey: '42' } } })
    expect(typed.ok && typed.link.external.jql).toBeUndefined()
    expect(trackerLinkFromDraft({ ...draft, siteUrl: 'https://gitlab.corp.example', projectKey: 'Garden' }, options)).toMatchObject({ ok: false, error: expect.stringMatching(/group\/project/u) as unknown })
  })

  it('parses the optional issue filter into link options and refuses unknown keys', () => {
    expect(parseGitLabFilter(' labels = backend, api ; milestone=v1.2;search=garden bed ')).toEqual({ ok: true, options: { filterLabels: 'backend,api', filterMilestone: 'v1.2', filterSearch: 'garden bed' } })
    expect(parseGitLabFilter('')).toEqual({ ok: true, options: {} })
    expect(parseGitLabFilter('assignee=ana')).toMatchObject({ ok: false })
    expect(formatGitLabFilter({ options: { filterLabels: 'backend,api', filterMilestone: 'v1.2' } })).toBe('labels=backend,api; milestone=v1.2')
    expect(trackerLinkFromDraft({ ...draft, siteUrl: 'https://gitlab.corp.example', projectKey: '42', filter: 'labels=team-garden' }, options)).toMatchObject({ ok: true, link: { options: { filterLabels: 'team-garden' } } })
  })

  it('needs the people mapping (its users show no email to a non-admin)', () => {
    expect(trackerNeedsPeopleMapping('gitlab')).toBe(true)
    expect(trackerNeedsPeopleMapping('jira')).toBe(false)
  })
})
