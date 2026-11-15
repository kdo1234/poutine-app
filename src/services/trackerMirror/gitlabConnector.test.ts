import { HttpError } from '../../domain/httpClient'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockGitLabServer, type MockGitLabServer, type MockGitLabServerOptions } from '../../test/mockTracker/mockGitLabServer'
import type { MirrorLink, TrackerConnector } from '../../domain/trackerMirror/mirrorTypes'
import { createGitLabConnector, gitlabIssueStatus, splitGitLabMarker, withGitLabMarker } from './gitlabConnector'
import { fetchTrackerTransport } from './trackerHttp'
import { at } from '../../test/at';

/**
 * The GitLab connector against the mock GitLab (a non-admin's view of REST
 * v4) — never a real GitLab here; `npm run tracker:gitlab:live` runs the
 * same behaviour against a real one in a throwaway container.
 */
let server: MockGitLabServer
let connector: TrackerConnector

const ana = { id: 11, username: 'ana', name: 'Ana Silva', email: 'ana@corp.example' }
const bo = { id: 12, username: 'bo', name: 'Bo Chen', email: 'bo.private@corp.example', publicEmail: 'bo@example.com' }
const cy = { id: 13, username: 'cy', name: 'Cy Diaz', email: 'cy.private@corp.example' }

async function start(options: MockGitLabServerOptions = {}) {
  server = await startMockGitLabServer({ users: [ana, bo, cy], selfId: ana.id, ...options })
  connector = createGitLabConnector(fetchTrackerTransport(server.url, server.token), { sleep: () => Promise.resolve() })
}

function link(overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id: 'mirror_gitlab',
    tracker: 'gitlab',
    siteUrl: server.url,
    external: { projectKey: String(server.projectId) },
    poutineProjectId: 'project_alpha',
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

async function listAll(target: MirrorLink, since?: string) {
  const items = []
  let cursor: string | undefined
  do {
    const page = await connector.listItems(target, { ...(since ? { since } : {}), ...(cursor ? { cursor } : {}) })
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

const writes = () => server.requestLog().filter((entry) => entry.method !== 'GET' && entry.path !== '/api/graphql')

beforeEach(async () => {
  await start()
})

afterEach(async () => {
  await server.close()
})

describe('GitLab connector — project', () => {
  it('describes a project typed as a path: the link stores the numeric id, the server version and edition', async () => {
    server.seedIssue({ title: 'one' })
    const described = await connector.describeProject(link({ external: { projectKey: server.projectPath } }))
    expect(described).toEqual({
      projectName: server.projectPath,
      projectKey: String(server.projectId),
      options: { projectPath: server.projectPath, serverVersion: '17.5.1', edition: 'ce' },
    })
  })

  it('records that the server holds several assignees when GitLab says so (Premium)', async () => {
    await server.close()
    await start({ multipleAssignees: true, enterprise: true })
    server.seedIssue({ title: 'one' })
    const described = await connector.describeProject(link())
    expect(described.options).toMatchObject({ edition: 'ee', multipleAssignees: true })
    expect(connector.capabilitiesFor?.(link({ options: { multipleAssignees: true } })).maxPersonAssignees).toBeUndefined()
    expect(connector.capabilitiesFor?.(link()).maxPersonAssignees).toBe(1)
  })

  it('refuses a GitLab older than 15.0, a project the token cannot see, and a Guest role', async () => {
    await server.close()
    await start({ version: '14.10.5' })
    await expect(connector.describeProject(link())).rejects.toThrow(/15\.0 or later/u)
    await server.close()
    await start({ accessLevel: 10 })
    await expect(connector.describeProject(link())).rejects.toThrow(/Reporter/u)
    await expect(connector.describeProject(link({ external: { projectKey: 'other/project' } }))).rejects.toThrow(/no project "other\/project"/u)
  })

  it('lists the project members for the people mapping (id, name, @username — no emails)', async () => {
    expect(await connector.listPeople?.(link())).toEqual([
      { externalId: '11', name: 'Ana Silva', handle: 'ana', isSelf: true },
      { externalId: '12', name: 'Bo Chen', handle: 'bo' },
      { externalId: '13', name: 'Cy Diaz', handle: 'cy' },
    ])
  })
})

describe('GitLab connector — listing', () => {
  it('pages through every issue, closed ones included, in the canonical shape', async () => {
    server.setPageSize(2)
    server.seedIssue({ title: 'open plain' })
    server.seedIssue({ title: 'in progress', labels: ['status::in-progress', 'backend', 'priority::high'], dueDate: '2026-10-02', assigneeIds: [ana.id] })
    server.seedIssue({ title: 'closed', state: 'closed', assigneeIds: [bo.id] })
    server.seedIssue({ title: 'hidden email', assigneeIds: [cy.id], description: 'Body text\n\n<!-- poutine:task_abc123 -->' })
    server.seedIssue({ title: 'archived', state: 'closed', labels: ['poutine-archived'] })

    const items = await listAll(link())

    expect(items.map((item) => item.fields.title)).toEqual(['open plain', 'in progress', 'closed', 'hidden email', 'archived'])
    expect(items[0]).toMatchObject({ externalId: `${server.projectId}:1`, key: '#1', archived: false, fields: { status: 'new', urgent: false, labels: [], assignees: [], dueDate: null } })
    expect(at(items, 1).fields).toMatchObject({
      status: 'open',
      urgent: true,
      labels: ['backend'],
      dueDate: '2026-10-02',
      // The token's own user: GitLab shows it its email.
      assignees: [{ kind: 'person', externalId: '11', displayName: 'Ana Silva', handle: 'ana', email: 'ana@corp.example' }],
    })
    // Another user's public email, never the private one.
    expect(at(items, 2).fields).toMatchObject({ status: 'done', assignees: [{ externalId: '12', email: 'bo@example.com' }] })
    // No email visible: the id only (the mapping UI resolves it).
    expect(at(items, 3).fields.assignees).toEqual([{ kind: 'person', externalId: '13', displayName: 'Cy Diaz', handle: 'cy' }])
    expect(items[3]).toMatchObject({ poutineTaskId: 'task_abc123', fields: { description: 'Body text' } })
    // Archived: closed + label, status left out so it never reads back as done.
    expect(items[4]).toMatchObject({ archived: true })
    expect(at(items, 4).fields.status).toBeUndefined()
  })

  it('lists incrementally with updated_after and narrows by the link filter', async () => {
    server.seedIssue({ title: 'old', labels: ['backend'] })
    const first = await listAll(link())
    const cursor = at(first, 0).updated
    server.seedIssue({ title: 'new frontend', labels: ['frontend'] })
    server.seedIssue({ title: 'new backend', labels: ['backend'] })
    const changed = await listAll(link(), new Date(Date.parse(cursor) + 1000).toISOString())
    expect(changed.map((item) => item.fields.title)).toEqual(['new frontend', 'new backend'])
    expect(server.requestLog().some((entry) => entry.path.includes('updated_after=') && entry.path.includes('order_by=updated_at'))).toBe(true)
    const filtered = await listAll(link({ options: { filterLabels: 'backend' } }))
    expect(filtered.map((item) => item.fields.title)).toEqual(['old', 'new backend'])
  })

  it('maps status labels through the link status map (and the opened default)', () => {
    const mapped = { statusMap: { 'workflow::todo': 'new' as const, 'workflow::doing': 'open' as const, 'workflow::review': 'done' as const, opened: 'open' as const } }
    expect(gitlabIssueStatus(mapped, { state: 'opened', labels: [] })).toBe('open')
    expect(gitlabIssueStatus(mapped, { state: 'opened', labels: ['workflow::todo'] })).toBe('new')
    expect(gitlabIssueStatus(mapped, { state: 'opened', labels: ['Workflow::Doing', 'workflow::review'] })).toBe('done')
    expect(gitlabIssueStatus(mapped, { state: 'closed', labels: ['workflow::todo'] })).toBe('done')
    expect(gitlabIssueStatus({}, { state: 'opened', labels: ['status::in-progress'] })).toBe('open')
  })

  it('keeps the marker at the end of the description and strips it on read', () => {
    expect(withGitLabMarker('Body', 'task_x')).toBe('Body\n\n<!-- poutine:task_x -->')
    expect(splitGitLabMarker('Body\n\n<!-- poutine:task_x -->')).toEqual({ text: 'Body', taskId: 'task_x' })
    expect(splitGitLabMarker('<!-- poutine:task_x -->')).toEqual({ text: '', taskId: 'task_x' })
    expect(splitGitLabMarker('No marker')).toEqual({ text: 'No marker' })
  })
})

describe('GitLab connector — writes', () => {
  it('creates an issue with the marker, status label, urgent label, due date, assignee and filter labels', async () => {
    const created = await connector.createItem(link({ options: { filterLabels: 'poutine-sync' } }), {
      title: 'From Poutine',
      status: 'open',
      urgent: true,
      dueDate: '2026-10-05',
      assignees: [{ kind: 'person', email: 'bo@example.com' }],
    }, 'task_local')
    const issue = server.issue(1)
    expect(issue).toMatchObject({ title: 'From Poutine', state: 'opened', dueDate: '2026-10-05', assigneeIds: [bo.id], description: '<!-- poutine:task_local -->' })
    expect(issue?.labels.sort()).toEqual(['poutine-sync', 'priority::high', 'status::in-progress'])
    expect(created).toMatchObject({ poutineTaskId: 'task_local', fields: { status: 'open', urgent: true, assignees: [{ externalId: '12', email: 'bo@example.com' }] } })
  })

  it('creates a done task as a closed issue', async () => {
    const created = await connector.createItem(link(), { title: 'Done already', status: 'done' }, 'task_done')
    expect(server.issue(1)?.state).toBe('closed')
    expect(created.fields.status).toBe('done')
  })

  it('S28: closes a skipped task with the poutine-skipped label, reads it back as skipped, and drops the label on reopen', async () => {
    const created = await connector.createItem(link(), { title: 'Skipped at birth', status: 'skipped' }, 'task_skip')
    expect(server.issue(1)).toMatchObject({ state: 'closed', labels: ['poutine-skipped'] })
    expect(created.fields).toMatchObject({ status: 'skipped', labels: [] })

    const seeded = server.seedIssue({ title: 'x', labels: ['backend'] })
    const id = `${server.projectId}:${seeded.iid}`
    const skipped = await connector.updateItem(link(), id, { status: 'skipped', labels: ['backend'] })
    expect(server.issue(seeded.iid)).toMatchObject({ state: 'closed' })
    expect(server.issue(seeded.iid)?.labels.sort()).toEqual(['backend', 'poutine-skipped'])
    expect(skipped.fields).toMatchObject({ status: 'skipped', labels: ['backend'] })
    const done = await connector.updateItem(link(), id, { status: 'done' })
    expect(server.issue(seeded.iid)).toMatchObject({ state: 'closed', labels: ['backend'] })
    expect(done.fields.status).toBe('done')
    await connector.updateItem(link(), id, { status: 'skipped' })
    const reopened = await connector.updateItem(link(), id, { status: 'new' })
    expect(server.issue(seeded.iid)).toMatchObject({ state: 'opened', labels: ['backend'] })
    expect(reopened.fields.status).toBe('new')
    // Reopened on GitLab with the label still on: the label means nothing on an open issue.
    expect(gitlabIssueStatus(link(), { state: 'opened', labels: ['poutine-skipped'] })).toBe('new')
  })

  it('updates only what changed: title, due date (cleared), status labels and state, labels next to managed ones', async () => {
    const seeded = server.seedIssue({ title: 'x', labels: ['status::in-progress', 'backend', 'priority::high'], dueDate: '2026-10-02' })
    const id = `${server.projectId}:${seeded.iid}`
    await connector.updateItem(link(), id, { title: 'y', dueDate: null, labels: ['frontend'] })
    expect(server.issue(seeded.iid)).toMatchObject({ title: 'y', dueDate: null })
    expect(server.issue(seeded.iid)?.labels.sort()).toEqual(['frontend', 'priority::high', 'status::in-progress'])

    await connector.updateItem(link(), id, { status: 'done' })
    expect(server.issue(seeded.iid)?.state).toBe('closed')
    const reopened = await connector.updateItem(link(), id, { status: 'new' })
    expect(server.issue(seeded.iid)?.state).toBe('opened')
    expect(server.issue(seeded.iid)?.labels).not.toContain('status::in-progress')
    expect(reopened.fields.status).toBe('new')

    server.clearRequestLog()
    await connector.updateItem(link(), id, { title: 'y', status: 'new' })
    expect(writes()).toEqual([])
  })

  it('pushes an unknown email: the other fields are saved and the item reports it', async () => {
    const seeded = server.seedIssue({ title: 'x' })
    const id = `${server.projectId}:${seeded.iid}`
    await expect(connector.updateItem(link(), id, { title: 'renamed', assignees: [{ kind: 'person', email: 'cy.private@corp.example' }] }))
      .rejects.toThrow(/no user for cy\.private@corp\.example.*other fields were saved/u)
    expect(server.issue(seeded.iid)?.title).toBe('renamed')
    // A stored GitLab id needs no email.
    await connector.updateItem(link(), id, { assignees: [{ kind: 'person', externalId: '13', email: 'cy@poutine.example' }] })
    expect(server.issue(seeded.iid)?.assigneeIds).toEqual([cy.id])
  })

  it('keeps GitLab-only extra assignees on a one-assignee link, and reports a server that drops them on a multiple-assignee link', async () => {
    await server.close()
    await start({ multipleAssignees: true })
    const seeded = server.seedIssue({ title: 'pair', assigneeIds: [ana.id, bo.id] })
    const id = `${server.projectId}:${seeded.iid}`
    const listed = await listAll(link())
    expect(at(listed, 0).fields.assignees?.map((assignee) => assignee.kind === 'person' ? assignee.externalId : '')).toEqual(['11'])
    await connector.updateItem(link(), id, { assignees: [{ kind: 'person', externalId: '13' }] })
    expect(server.issue(seeded.iid)?.assigneeIds).toEqual([cy.id, bo.id])

    const both = link({ options: { multipleAssignees: true } })
    await connector.updateItem(both, id, { assignees: [{ kind: 'person', externalId: '11' }, { kind: 'person', externalId: '12' }] })
    expect(server.issue(seeded.iid)?.assigneeIds).toEqual([ana.id, bo.id])
    server.setMultipleAssignees(false)
    await expect(connector.updateItem(both, id, { assignees: [{ kind: 'person', externalId: '13' }, { kind: 'person', externalId: '12' }] }))
      .rejects.toThrow(/kept only the first assignee/u)
  })

  it('reads one issue by id outside the link filter, and answers null for a deleted one', async () => {
    const seeded = server.seedIssue({ title: 'outside the milestone' })
    const filtered = link({ options: { filterMilestone: 'Sprint 9' } })
    expect(await listAll(filtered)).toEqual([])
    expect(await connector.getItem(filtered, `${server.projectId}:${seeded.iid}`)).toMatchObject({ fields: { title: 'outside the milestone' } })
    server.deleteIssue(seeded.iid)
    expect(await connector.getItem(filtered, `${server.projectId}:${seeded.iid}`)).toBeNull()
  })

  it('finds the issue a create made by its marker, whatever the link filter', async () => {
    const filtered = link({ options: { filterMilestone: 'Sprint 9' } })
    server.seedIssue({ title: 'other' })
    const created = await connector.createItem(filtered, { title: 'made by Poutine' }, 'task_made')
    expect(await connector.findCreatedItem(filtered, 'task_made', '2026-01-01T00:00:00.000Z')).toMatchObject({ externalId: created.externalId, poutineTaskId: 'task_made' })
    expect(await connector.findCreatedItem(filtered, 'task_other', '2026-01-01T00:00:00.000Z')).toBeNull()
  })

  it('archives as closed + poutine-archived in one request (never a delete) and unarchives by reopening', async () => {
    const seeded = server.seedIssue({ title: 'x', labels: ['status::in-progress'] })
    const id = `${server.projectId}:${seeded.iid}`
    server.clearRequestLog()
    const archived = await connector.archiveItem(link(), id)
    expect(writes()).toHaveLength(1)
    expect(server.issue(seeded.iid)).toMatchObject({ state: 'closed' })
    expect(server.issue(seeded.iid)?.labels).toContain('poutine-archived')
    expect(archived).toMatchObject({ archived: true })
    expect(archived?.fields.status).toBeUndefined()
    const restored = await connector.unarchiveItem(link(), id)
    expect(server.issue(seeded.iid)?.state).toBe('opened')
    expect(restored).toMatchObject({ archived: false, fields: { status: 'open' } })
    expect(server.requestLog().some((entry) => entry.method === 'DELETE')).toBe(false)
  })
})

describe('GitLab connector — errors', () => {
  it('turns token problems into readable auth errors', async () => {
    const cases: Array<[() => void, RegExp]> = [
      [() => server.setTokenState('expired'), /has expired/u],
      [() => server.setTokenState('revoked'), /was revoked/u],
      [() => { server.setTokenState('active'); server.disablePersonalAccessTokens(true) }, /personal access tokens may be disabled/u],
      [() => { server.disablePersonalAccessTokens(false); server.setTokenScopes(['read_api']) }, /does not have the api scope/u],
    ]
    for (const [arrange, message] of cases) {
      arrange()
      const failing = message.source.includes('api scope')
        ? connector.createItem(link(), { title: 'x' }, 'task_x')
        : connector.listItems(link(), {})
      await expect(failing).rejects.toMatchObject({ code: 'auth', message: expect.stringMatching(message) as unknown })
    }
  })

  it('waits out a short 429 and stops the run on a long one', async () => {
    server.seedIssue({ title: 'x' })
    server.rateLimitNext(1, 1)
    expect(await listAll(link())).toHaveLength(1)
    server.rateLimitNext(1, 120)
    const error = await connector.listItems(link(), {}).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({ code: 'rate-limited', retryAfterMs: 120_000 })
  })
})

describe('splitGitLabMarker keeps the matches of the pattern it replaced', () => {
  const old = (description: string) => {
    const match = /\n*<!--\s*poutine:(task_[A-Za-z0-9_-]+)\s*-->\s*$/u.exec(description)
    return match ? { text: description.slice(0, match.index).trimEnd(), taskId: match[1] } : { text: description }
  }

  it('answers as the old pattern did on generated descriptions', () => {
    let seed = 0x9e3779b9
    const next = () => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return (seed >>> 0) / 0x100000000
    }
    const parts = ['\n', '\n\n', ' ', '\t', '<!--', '-->', 'poutine:', 'task_a1', 'task_', 'x', '<!-- poutine:task_z -->', '\r', ' ']
    for (let count = 0; count < 20000; count += 1) {
      const text = Array.from({ length: Math.floor(next() * 9) }, () => parts[Math.floor(next() * parts.length)]).join('')
      expect(splitGitLabMarker(text), JSON.stringify(text)).toEqual(old(text))
    }
  })

  it('reads a long run of newlines before a marker, and before text, in linear time', () => {
    const started = performance.now()
    expect(splitGitLabMarker(`a${'\n'.repeat(200_000)}<!-- poutine:task_x -->`)).toEqual({ text: 'a', taskId: 'task_x' })
    expect(splitGitLabMarker(`a${'\n'.repeat(200_000)}<!-- poutine:task_x --> b`)).toEqual({ text: `a${'\n'.repeat(200_000)}<!-- poutine:task_x --> b` })
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
