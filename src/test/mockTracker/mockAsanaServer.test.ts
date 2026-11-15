// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMockAsanaServer, type MockAsanaServer } from './mockAsanaServer'
import { at } from '../at';

let server: MockAsanaServer

async function call(method: string, path: string, body?: unknown, token = server.token) {
  const response = await fetch(`${server.url}/api/1.0${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify({ data: body }) }),
  })
  const text = await response.text()
  return { status: response.status, headers: response.headers, json: text ? JSON.parse(text) as Record<string, unknown> : null }
}

beforeEach(async () => {
  server = await startMockAsanaServer({
    users: [{ gid: 'u-ana', email: 'ana@example.com', name: 'Ana Silva' }],
    teams: [{ gid: 't-eng', name: 'Engineering' }],
    teamField: { name: 'Team', subtype: 'enum', options: ['Engineering', 'Design'] },
  })
})

afterEach(async () => {
  await server.close()
})

describe('mock Asana server', () => {
  it('needs the personal access token and answers in the Asana error envelope', async () => {
    const response = await call('GET', `/projects/${server.projectGid}`, undefined, 'wrong')
    expect(response.status).toBe(401)
    expect(response.json).toEqual({ errors: [{ message: 'Not Authorized' }] })
  })

  it('describes the project with its workspace, team, sections and team custom field', async () => {
    const project = await call('GET', `/projects/${server.projectGid}`)
    expect(project.json?.data).toMatchObject({ gid: server.projectGid, name: 'Mock Asana project', workspace: { gid: server.workspaceGid } })
    const sections = await call('GET', `/projects/${server.projectGid}/sections`)
    expect((sections.json?.data as Array<{ name: string }>).map((section) => section.name)).toEqual(['To do', 'Doing', 'Done'])
    const settings = await call('GET', `/projects/${server.projectGid}/custom_field_settings`)
    expect(settings.json?.data).toEqual([expect.objectContaining({ custom_field: expect.objectContaining({ name: 'Team', resource_subtype: 'enum' }) })])
    const teams = await call('GET', `/workspaces/${server.workspaceGid}/teams`)
    expect(teams.json?.data).toEqual([{ gid: 't-eng', name: 'Engineering', resource_type: 'team' }])
  })

  it('creates a task with an assignee by email, a section and an external marker', async () => {
    const created = await call('POST', '/tasks', {
      name: 'Ship it',
      notes: 'Body',
      projects: [server.projectGid],
      memberships: [{ project: server.projectGid, section: server.sectionGid('Doing') }],
      assignee: 'ana@example.com',
      due_on: '2026-10-01',
      external: { gid: 'poutine:task_a', data: 'task_a' },
    })
    expect(created.status).toBe(201)
    expect(created.json?.data).toMatchObject({
      name: 'Ship it',
      notes: 'Body',
      completed: false,
      due_on: '2026-10-01',
      assignee: { gid: 'u-ana', email: 'ana@example.com', name: 'Ana Silva' },
      memberships: [{ project: { gid: server.projectGid }, section: { name: 'Doing' } }],
      external: { gid: 'poutine:task_a', data: 'task_a' },
    })
    const duplicate = await call('POST', '/tasks', { name: 'x', projects: [server.projectGid], external: { gid: 'poutine:task_a', data: 'task_a' } })
    expect(duplicate.status).toBe(400)
  })

  it('rejects an unknown assignee email and tags written through PUT', async () => {
    const task = server.seedTask({ name: 'x' })
    expect((await call('PUT', `/tasks/${task.gid}`, { assignee: 'nobody@example.com' })).status).toBe(400)
    expect((await call('PUT', `/tasks/${task.gid}`, { tags: ['1'] })).status).toBe(400)
  })

  it('completes, tags, moves between sections and bumps modified_at', async () => {
    const task = server.seedTask({ name: 'x' })
    const before = task.modified_at
    await call('PUT', `/tasks/${task.gid}`, { completed: true })
    const tag = await call('POST', `/workspaces/${server.workspaceGid}/tags`, { name: 'Archived' })
    const tagGid = (tag.json?.data as { gid: string }).gid
    expect((await call('POST', `/tasks/${task.gid}/addTag`, { tag: tagGid })).status).toBe(200)
    expect((await call('POST', `/sections/${server.sectionGid('Done')}/addTask`, { task: task.gid })).status).toBe(200)
    const fetched = (await call('GET', `/tasks/${task.gid}`)).json?.data as Record<string, unknown>
    expect(fetched).toMatchObject({ completed: true, tags: [{ gid: tagGid, name: 'Archived' }], memberships: [{ section: { name: 'Done' } }] })
    expect(String(fetched.modified_at) > before).toBe(true)
    await call('POST', `/tasks/${task.gid}/removeTag`, { tag: tagGid })
    expect(server.task(task.gid)?.tags).toEqual([])
  })

  it('lists project tasks with offset pagination and modified_since', async () => {
    server.setPageSize(2)
    for (const name of ['a', 'b', 'c']) server.seedTask({ name })
    const first = await call('GET', `/tasks?project=${server.projectGid}`)
    expect((first.json?.data as unknown[]).length).toBe(2)
    const nextPage = first.json?.next_page as { offset: string; path: string }
    expect(nextPage.path).toContain(`offset=${nextPage.offset}`)
    const second = await call('GET', `/tasks?project=${server.projectGid}&offset=${nextPage.offset}`)
    expect((second.json?.data as Array<{ name: string }>).map((task) => task.name)).toEqual(['c'])
    expect(second.json?.next_page).toBeNull()
    const edited = server.editTask(at(server.tasks(), 1).gid, { name: 'B' })
    const changed = await call('GET', `/tasks?project=${server.projectGid}&modified_since=${encodeURIComponent(edited.modified_at)}`)
    expect((changed.json?.data as Array<{ name: string }>).map((task) => task.name)).toEqual(['B'])
    expect((await call('GET', `/tasks?project=${server.projectGid}&limit=500`)).status).toBe(400)
  })

  it('answers 429 with Retry-After when rate limiting', async () => {
    server.rateLimitNext(1, 7)
    const limited = await call('GET', `/projects/${server.projectGid}`)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('7')
    expect((await call('GET', `/projects/${server.projectGid}`)).status).toBe(200)
  })

  it('can refuse the external field like an Asana that only allows it for OAuth apps', async () => {
    server.rejectExternal(true)
    const refused = await call('POST', '/tasks', { name: 'x', projects: [server.projectGid], external: { gid: 'poutine:t', data: 't' } })
    expect(refused.status).toBe(400)
    expect(JSON.stringify(refused.json)).toContain('external')
  })
})
