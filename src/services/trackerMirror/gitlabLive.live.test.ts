import { recordWithDefaults } from '../../domain/newRecord'
import { beforeAll, expect, it } from 'vitest'
import { describeOptIn } from '../../test/skipPolicy'
import { personDirectoryFromCandidates } from '../../domain/personResolver'
import type { PersonRecord, TaskRecord } from '../../domain/types'
import { createMirrorPeoplePort, mirrorPersonLookupFromDirectory, noMirrorTeams, type MirrorRecordStore, type MirrorTaskStore, type MirrorTrackerAccountStore } from '../../domain/trackerMirror/mirrorPorts'
import { runMirrorLink, type MirrorRunContext } from '../../domain/trackerMirror/mirrorEngine'
import { mirrorTrackerAccountKey } from '../../domain/trackerMirror/mirrorLinks'
import type { MirrorLink, MirrorRecord, RemoteItem, TrackerConnector } from '../../domain/trackerMirror/mirrorTypes'
import { gitlabGet, liveBaseUrl, liveEnabled, liveFixture, liveLink, liveTransport, type LiveRequestLog } from '../../test/liveTrackerHarness'
import { createGitLabConnector } from './gitlabConnector'

/**
 * The GitLab live gate: the connector, the tracker relay and the mirror engine
 * against a REAL GitLab (a throwaway container started by
 * scripts/gitlab-live-test.mjs), as a non-admin Developer. Skipped unless that
 * script provides the environment.
 */
/** A person's `[external] trackerAccounts` (the flat external table holds any value). */
const accountsOf = (person: PersonRecord | undefined): string[] => {
  const value = person?.external?.trackerAccounts
  return Array.isArray(value) ? [...value] : []
}
type RawIssue = { iid: number; title: string; description: string | null; state: string; labels: string[]; due_date: string | null; assignees: Array<{ id: number }> }

const { ana, bo, cy } = liveFixture.users ?? {}
let connector: TrackerConnector
let exchanges: LiveRequestLog
let link: MirrorLink
const iidOf = (item: RemoteItem) => Number(item.externalId.split(':')[1])
const tick = () => new Promise((done) => { setTimeout(done, 1100) })

async function listAll(target: MirrorLink, since?: string): Promise<RemoteItem[]> {
  const items: RemoteItem[] = []
  let cursor: string | undefined
  do {
    const page = await connector.listItems(target, { ...(since ? { since } : {}), ...(cursor ? { cursor } : {}) })
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

describeOptIn(liveEnabled, 'set POUTINE_LIVE=1, POUTINE_GITLAB_LIVE_URL and POUTINE_GITLAB_LIVE_TOKEN (scripts/gitlab-live-test.mjs does)')(`GitLab live gate (${liveBaseUrl})`, () => {
  beforeAll(async () => {
    exchanges = []
    connector = createGitLabConnector(await liveTransport('api', exchanges))
    link = liveLink()
  })

  it('describes the project as the non-admin token user: numeric id, version, edition (CE: one assignee)', async () => {
    const described = await connector.describeProject(liveLink({ external: { projectKey: liveFixture.projectPath } }))
    expect(described.projectKey).toBe(String(liveFixture.projectId))
    expect(described.projectName).toBe(liveFixture.projectPath)
    expect(described.options).toMatchObject({ projectPath: liveFixture.projectPath, edition: 'ce' })
    expect(String(described.options?.serverVersion)).toMatch(/^19\.4\.1/u)
    expect(described.options?.multipleAssignees).toBeUndefined()
    const me = await gitlabGet<{ id: number; is_admin?: boolean }>('/user')
    expect(me.id).toBe(ana.id)
    expect(me.is_admin ?? false).toBe(false)
  })

  it('lists the project members for the people mapping: ids, names, @usernames, the token user marked, no emails', async () => {
    const people = await connector.listPeople?.(link) ?? []
    const byId = new Map(people.map((person) => [person.externalId, person]))
    expect(byId.get(String(ana.id))).toEqual({ externalId: String(ana.id), name: 'Ana Silva', handle: 'poutine-ana', isSelf: true })
    expect(byId.get(String(bo.id))).toEqual({ externalId: String(bo.id), name: 'Bo Chen', handle: 'poutine-bo' })
    expect(byId.get(String(cy.id))).toEqual({ externalId: String(cy.id), name: 'Cy Diaz', handle: 'poutine-cy' })
    expect(JSON.stringify(people)).not.toMatch(/@corp\.test/u)
  })

  it('creates an issue with the marker, status and urgent labels, due date and assignee; GitLab stores exactly that', async () => {
    const created = await connector.createItem(link, { title: 'Live create', status: 'open', urgent: true, dueDate: '2026-11-05', labels: ['backend'], assignees: [{ kind: 'person', externalId: String(bo.id) }] }, 'task_live_create')
    const raw = await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)
    expect(raw).toMatchObject({ title: 'Live create', state: 'opened', due_date: '2026-11-05', assignees: [{ id: bo.id }] })
    expect(raw.description).toBe('<!-- poutine:task_live_create -->')
    expect([...raw.labels].sort()).toEqual(['backend', 'priority::high', 'status::in-progress'])
    expect(created).toMatchObject({ poutineTaskId: 'task_live_create', fields: { title: 'Live create', status: 'open', urgent: true, dueDate: '2026-11-05', labels: ['backend'], description: '' } })
  })

  it('updates title, labels and due date (cleared), closes and reopens through status, and a no-op update writes nothing', async () => {
    const created = await connector.createItem(link, { title: 'Live update', status: 'new' }, 'task_live_update')
    const id = created.externalId
    await connector.updateItem(link, id, { title: 'Live updated', dueDate: '2026-12-24', labels: ['frontend'] })
    await connector.updateItem(link, id, { dueDate: null })
    let raw = await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)
    expect(raw).toMatchObject({ title: 'Live updated', due_date: null, labels: ['frontend'] })
    const closed = await connector.updateItem(link, id, { status: 'done' })
    expect(closed.fields.status).toBe('done')
    expect((await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)).state).toBe('closed')
    const reopened = await connector.updateItem(link, id, { status: 'open' })
    raw = await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)
    expect(raw.state).toBe('opened')
    expect([...raw.labels].sort()).toEqual(['frontend', 'status::in-progress'])
    expect(reopened.fields.status).toBe('open')
    const back = await connector.updateItem(link, id, { status: 'new', urgent: false })
    expect(back.fields).toMatchObject({ status: 'new', urgent: false })
    exchanges.length = 0
    await connector.updateItem(link, id, { title: 'Live updated', status: 'new', labels: ['frontend'], dueDate: null })
    expect(exchanges.filter((exchange) => exchange.method !== 'GET')).toEqual([])
  })

  it('matches people by GitLab id: the token user carries its own email, a public email shows, a hidden one stays an id', async () => {
    const created = await connector.createItem(link, { title: 'Live people', assignees: [{ kind: 'person', externalId: String(ana.id) }] }, 'task_live_people')
    expect(created.fields.assignees).toEqual([{ kind: 'person', externalId: String(ana.id), displayName: 'Ana Silva', handle: 'poutine-ana', email: ana.email }])
    const bos = await connector.updateItem(link, created.externalId, { assignees: [{ kind: 'person', email: bo.publicEmail }] })
    expect(bos.fields.assignees).toEqual([{ kind: 'person', externalId: String(bo.id), displayName: 'Bo Chen', handle: 'poutine-bo', email: bo.publicEmail }])
    const cys = await connector.updateItem(link, created.externalId, { assignees: [{ kind: 'person', externalId: String(cy.id) }] })
    expect(cys.fields.assignees).toEqual([{ kind: 'person', externalId: String(cy.id), displayName: 'Cy Diaz', handle: 'poutine-cy' }])
    // Cy's private address finds nobody: GitLab shows a non-admin public emails only.
    await expect(connector.updateItem(link, created.externalId, { title: 'Live people 2', assignees: [{ kind: 'person', email: 'cy.diaz@corp.test' }] }))
      .rejects.toThrow(/no user for cy\.diaz@corp\.test.*other fields were saved/u)
    expect((await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)).title).toBe('Live people 2')
  })

  it('GitLab CE keeps one assignee: a multiple-assignee link is told so; a one-assignee link writes the first', async () => {
    const created = await connector.createItem(link, { title: 'Live assignees' }, 'task_live_assignees')
    const several = liveLink({ options: { multipleAssignees: true } })
    await expect(connector.updateItem(several, created.externalId, { assignees: [{ kind: 'person', externalId: String(ana.id) }, { kind: 'person', externalId: String(bo.id) }] }))
      .rejects.toThrow(/kept only the first assignee/u)
    const one = await connector.updateItem(link, created.externalId, { assignees: [{ kind: 'person', externalId: String(cy.id) }] })
    expect((await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)).assignees).toEqual([expect.objectContaining({ id: cy.id })])
    expect(one.fields.assignees).toHaveLength(1)
    const none = await connector.updateItem(link, created.externalId, { assignees: [] })
    expect(none.fields.assignees).toEqual([])
    expect((await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)).assignees).toEqual([])
  })

  it('lists everything (closed included) in pages, and incrementally only what changed since a cursor (updated_after)', async () => {
    await connector.createItem(link, { title: 'Live closed', status: 'done' }, 'task_live_closed')
    const paged = createGitLabConnector(await liveTransport('api', exchanges), undefined, { pageSize: 2 })
    const pages: number[] = []
    const full: RemoteItem[] = []
    let next: string | undefined
    do {
      const page = await paged.listItems(link, next ? { cursor: next } : {})
      pages.push(page.items.length)
      full.push(...page.items)
      next = page.nextCursor
    } while (next)
    expect(full.length).toBeGreaterThanOrEqual(5)
    expect(pages.length).toBe(Math.ceil(full.length / 2))
    expect(new Set(full.map((item) => item.externalId)).size).toBe(full.length)
    expect(full.find((item) => item.fields.title === 'Live closed')?.fields.status).toBe('done')
    const cursor = full.reduce((latest, item) => (item.updated > latest ? item.updated : latest), '')
    await tick()
    const target = full.find((item) => item.fields.title === 'Live create') as RemoteItem
    await connector.updateItem(link, target.externalId, { title: 'Live create (edited)' })
    const changed = await listAll(link, new Date(Date.parse(cursor) + 1).toISOString())
    expect(changed.map((item) => item.fields.title)).toEqual(['Live create (edited)'])
    expect(exchanges.some((exchange) => exchange.path.endsWith('/issues') && exchange.method === 'GET')).toBe(true)
  })

  it('archives as closed + poutine-archived (never deleted) and unarchives by reopening without the label', async () => {
    const created = await connector.createItem(link, { title: 'Live archive', status: 'open' }, 'task_live_archive')
    const archived = await connector.archiveItem(link, created.externalId)
    let raw = await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)
    expect(raw.state).toBe('closed')
    expect(raw.labels).toContain('poutine-archived')
    expect(archived).toMatchObject({ archived: true })
    expect(archived?.fields.status).toBeUndefined()
    const restored = await connector.unarchiveItem(link, created.externalId)
    raw = await gitlabGet<RawIssue>(`/projects/${liveFixture.projectId}/issues/${iidOf(created)}`)
    expect(raw.state).toBe('opened')
    expect(raw.labels).not.toContain('poutine-archived')
    expect(restored).toMatchObject({ archived: false, fields: { status: 'open' } })
  })

  it('names token problems: expired, revoked, and a token without the api scope', async () => {
    const expired = createGitLabConnector(await liveTransport('expired'))
    await expect(expired.listItems(link, {})).rejects.toMatchObject({ code: 'auth', message: expect.stringMatching(/has expired/u) as unknown })
    const revoked = createGitLabConnector(await liveTransport('revoked'))
    await expect(revoked.listItems(link, {})).rejects.toMatchObject({ code: 'auth', message: expect.stringMatching(/was revoked/u) as unknown })
    const readOnly = createGitLabConnector(await liveTransport('readApi'))
    expect((await readOnly.listItems(link, {})).items.length).toBeGreaterThan(0)
    await expect(readOnly.createItem(link, { title: 'nope' }, 'task_live_nope')).rejects.toMatchObject({ code: 'auth', message: expect.stringMatching(/api scope/u) as unknown })
  })
})

describeOptIn(liveEnabled, 'set POUTINE_LIVE=1, POUTINE_GITLAB_LIVE_URL and POUTINE_GITLAB_LIVE_TOKEN (scripts/gitlab-live-test.mjs does)')('GitLab live gate — the mirror engine end to end', () => {
  let tasks: Map<string, TaskRecord>
  let people: PersonRecord[]
  let savedRecords: MirrorRecord[]
  let engineExchanges: LiveRequestLog
  let engineLink: MirrorLink
  let clock = Date.parse('2026-10-17T10:00:00.000Z')
  const at = '2026-10-01T00:00:00Z'
  // A label of its own per run: only this run's issues are in the engine's scope.
  const engineLabel = `engine-live-${Date.now()}`

  const taskStore: MirrorTaskStore = {
    listProjectTasks: (id) => Promise.resolve([...tasks.values()].filter((candidate) => candidate.projectId === id).map((candidate) => ({ ...candidate }))),
    readTask: (id) => Promise.resolve(tasks.has(id) ? { ...tasks.get(id) as TaskRecord } : null),
    createTask: (record) => {
      tasks.set(record.id, { ...record })
      return Promise.resolve()
    },
    patchTask: (id, patch) => {
      tasks.set(id, { ...tasks.get(id) as TaskRecord, ...patch })
      return Promise.resolve()
    },
  }
  const records: MirrorRecordStore = {
    load: () => Promise.resolve(structuredClone(savedRecords)),
    save: (_linkId, next) => {
      savedRecords = structuredClone(next)
      return Promise.resolve()
    },
  }
  const accounts: MirrorTrackerAccountStore = {
    personFor: (key) => people.find((candidate) => accountsOf(candidate).includes(key))?.id ?? null,
    accountsOf: (personId) => accountsOf(people.find((candidate) => candidate.id === personId)),
    add: (personId, key) => {
      people = people.map((candidate) => (candidate.id === personId ? { ...candidate, external: { trackerAccounts: [...new Set([...accountsOf(candidate), key])] } } : candidate))
      return Promise.resolve()
    },
  }

  async function context(overrides: Partial<MirrorRunContext> = {}): Promise<MirrorRunContext> {
    return {
      link: engineLink,
      connector: createGitLabConnector(await liveTransport('api', engineExchanges)),
      tasks: taskStore,
      people: createMirrorPeoplePort({
        people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates(people)),
        createPerson: (created) => {
          people.push(created)
          return Promise.resolve()
        },
        vaultId: 'vault_live',
        now: () => new Date(clock),
        trackerAccounts: accounts,
      }),
      teams: noMirrorTeams,
      inbox: { openConflictIds: () => Promise.resolve(new Set()), record: () => Promise.resolve() },
      records,
      now: () => new Date((clock += 1000)),
      ...overrides,
    }
  }
  const writes = () => engineExchanges.filter((exchange) => exchange.method !== 'GET' && exchange.path !== '/api/graphql')

  beforeAll(() => {
    tasks = new Map()
    savedRecords = []
    engineExchanges = []
    people = [
      recordWithDefaults('person', { id: 'person_ana', firstName: 'Ana', lastName: 'Silva', emails: [ana.email], primaryEmail: ana.email, createdAt: at, updatedAt: at }),
      recordWithDefaults('person', { id: 'person_bo', firstName: 'Bo', lastName: 'Chen', emails: [bo.publicEmail], primaryEmail: bo.publicEmail, createdAt: at, updatedAt: at }),
      recordWithDefaults('person', { id: 'person_cy', firstName: 'Cy', lastName: 'Diaz', emails: ['cy@poutine.test'], primaryEmail: 'cy@poutine.test', createdAt: at, updatedAt: at }),
    ]
    // Only issues carrying this run's label are in scope (the earlier checks' issues stay out).
    engineLink = liveLink({ id: 'mirror_gitlabengine', options: { filterLabels: engineLabel } })
  })

  it('mirrors both ways, matches the token user and a public email, reports the hidden-email user, then polls quietly', async () => {
    const seededByGitLab = await createGitLabConnector(await liveTransport('api')).createItem(engineLink, { title: 'Engine from GitLab', labels: [engineLabel], assignees: [{ kind: 'person', externalId: String(cy.id) }] }, 'task_unused_marker')
    // Make it a plain GitLab issue: no Poutine marker.
    await fetch(`${liveBaseUrl}/api/v4/projects/${liveFixture.projectId}/issues/${iidOf(seededByGitLab)}`, {
      method: 'PUT',
      headers: { 'PRIVATE-TOKEN': process.env.POUTINE_GITLAB_LIVE_TOKEN ?? '', 'content-type': 'application/json' },
      body: JSON.stringify({ description: 'Written in GitLab' }),
    })
    tasks.set('task_engine_ana', recordWithDefaults('task', { id: 'task_engine_ana', name: 'Engine for Ana', status: 'open', assignees: ['person_ana'], urgent: true, dueDate: '2026-11-20', projectId: 'project_live', createdAt: at, updatedAt: at }))
    tasks.set('task_engine_bo', recordWithDefaults('task', { id: 'task_engine_bo', name: 'Engine for Bo', status: 'new', assignees: ['person_bo'], urgent: false, projectId: 'project_live', createdAt: at, updatedAt: at }))

    const first = await runMirrorLink(await context())

    expect(first.error).toBeUndefined()
    expect(first.counts).toMatchObject({ createdLocal: 1, createdRemote: 2 })
    expect(first.itemErrors).toEqual([expect.stringMatching(/GitLab user Cy Diaz \(@poutine-cy\) is not mapped/u)])
    const imported = [...tasks.values()].find((candidate) => candidate.name === 'Engine from GitLab') as TaskRecord
    expect(imported.assignees).toEqual([])
    const raw = await gitlabGet<RawIssue[]>(`/projects/${liveFixture.projectId}/issues?labels=${engineLabel}&state=all&per_page=100`)
    expect(raw.find((issue) => issue.title === 'Engine for Ana')).toMatchObject({ assignees: [{ id: ana.id }], due_date: '2026-11-20' })
    expect(raw.find((issue) => issue.title === 'Engine for Bo')).toMatchObject({ assignees: [{ id: bo.id }] })
    expect(people.find((candidate) => candidate.id === 'person_ana')?.external?.trackerAccounts).toEqual([mirrorTrackerAccountKey(engineLink, String(ana.id))])
    expect(people.find((candidate) => candidate.id === 'person_bo')?.external?.trackerAccounts).toEqual([mirrorTrackerAccountKey(engineLink, String(bo.id))])
    expect(people).toHaveLength(3)

    engineExchanges.length = 0
    const second = await runMirrorLink(await context())
    expect(second.counts).toEqual({ createdLocal: 0, createdRemote: 0, updatedLocal: 0, updatedRemote: 0, archivedLocal: 0, archivedRemote: 0, conflicts: 0 })
    expect(second.itemErrors).toEqual([])
    expect(writes()).toEqual([])

    // Mapping Cy by hand (what Settings → People stores): the next full run adds Cy, GitLab untouched.
    people = people.map((candidate) => (candidate.id === 'person_cy' ? { ...candidate, external: { trackerAccounts: [mirrorTrackerAccountKey(engineLink, String(cy.id))] } } : candidate))
    engineExchanges.length = 0
    const third = await runMirrorLink(await context())
    expect(third.counts).toMatchObject({ updatedLocal: 1, updatedRemote: 0 })
    expect(tasks.get(imported.id)?.assignees).toEqual(['person_cy'])
    expect(writes()).toEqual([])
  })

  it('a GitLab close and a Poutine archive travel both ways; an issue carrying the marker is adopted, never duplicated', async () => {
    const forAna = (await gitlabGet<RawIssue[]>(`/projects/${liveFixture.projectId}/issues?labels=${engineLabel}&state=all&per_page=100`)).find((issue) => issue.title === 'Engine for Ana') as RawIssue
    await fetch(`${liveBaseUrl}/api/v4/projects/${liveFixture.projectId}/issues/${forAna.iid}`, {
      method: 'PUT',
      headers: { 'PRIVATE-TOKEN': process.env.POUTINE_GITLAB_LIVE_TOKEN ?? '', 'content-type': 'application/json' },
      body: JSON.stringify({ state_event: 'close' }),
    })
    tasks.set('task_engine_bo', { ...tasks.get('task_engine_bo') as TaskRecord, archived: true })
    await runMirrorLink(await context())
    expect(tasks.get('task_engine_ana')?.status).toBe('done')
    const bos = await gitlabGet<RawIssue[]>(`/projects/${liveFixture.projectId}/issues?labels=${engineLabel}&state=all&per_page=100`)
    expect(bos.find((issue) => issue.title === 'Engine for Bo')).toMatchObject({ state: 'closed', labels: expect.arrayContaining(['poutine-archived']) as unknown })

    // A run that died before saving its records: the next one adopts by marker.
    tasks.set('task_engine_new', recordWithDefaults('task', { id: 'task_engine_new', name: 'Engine adopt', status: 'new', assignees: [], urgent: false, projectId: 'project_live', createdAt: at, updatedAt: at }))
    await runMirrorLink(await context())
    savedRecords = savedRecords.filter((record) => record.taskId !== 'task_engine_new')
    const adopted = await runMirrorLink(await context())
    expect(adopted.counts.createdRemote).toBe(0)
    const all = await gitlabGet<RawIssue[]>(`/projects/${liveFixture.projectId}/issues?labels=${engineLabel}&state=all&per_page=100`)
    expect(all.filter((issue) => issue.title === 'Engine adopt')).toHaveLength(1)
    expect(savedRecords.some((record) => record.taskId === 'task_engine_new')).toBe(true)
    engineExchanges.length = 0
    const quiet = await runMirrorLink(await context())
    expect(quiet.itemErrors).toEqual([])
    expect(writes()).toEqual([])
  })
})
