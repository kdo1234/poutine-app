// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { startMockTrackerServer, type MockTrackerServer } from './mockTrackerServer'

let server: MockTrackerServer | null = null

afterEach(async () => {
  await server?.close()
  server = null
})

function basic(email: string, token: string) {
  return `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`
}

async function call(path: string, init: { method?: string; auth: string; body?: unknown }) {
  const response = await fetch(`${server?.url}${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: init.auth, 'content-type': 'application/json' },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> : null }
}

describe('mock Jira Cloud (REST v3)', () => {
  it('needs Basic email:token auth and reports a Cloud deployment', async () => {
    server = await startMockTrackerServer({ jira: { flavor: 'cloud' } })
    const auth = basic(server.jira.accountEmail, server.token)
    expect((await call('/rest/api/2/serverInfo', { auth: `Bearer ${server.token}` })).status).toBe(401)
    expect((await call('/rest/api/2/serverInfo', { auth })).body).toMatchObject({ deploymentType: 'Cloud' })
    expect((await call('/rest/api/3/project/MOCK', { auth })).body).toMatchObject({ key: 'MOCK', name: 'Mock project' })
  })

  it('pages search/jql with nextPageToken, returns requested properties and hides private emails', async () => {
    server = await startMockTrackerServer({
      jira: {
        flavor: 'cloud',
        users: [
          { id: '557058:ana', displayName: 'Ana Taylor', email: 'ana@example.com' },
          { id: '557058:bo', displayName: 'Bo Chen', email: 'bo@example.com', emailVisible: true },
        ],
      },
    })
    const auth = basic(server.jira.accountEmail, server.token)
    server.jira.setPageSize(2)
    server.jira.seedIssue({ summary: 'a', assigneeId: '557058:ana', properties: { poutine: { taskId: 'task_a' } } })
    server.jira.seedIssue({ summary: 'b', assigneeId: '557058:bo' })
    server.jira.seedIssue({ summary: 'c', labels: ['x'] })
    const first = await call('/rest/api/3/search/jql', { method: 'POST', auth, body: { jql: 'project = "MOCK" ORDER BY key ASC', properties: ['poutine'], fields: ['*all'] } })
    const issues = first.body?.issues as Array<{ key: string; fields: { assignee: Record<string, unknown> | null }; properties: Record<string, unknown> }>
    expect(issues.map((issue) => issue.key)).toEqual(['MOCK-1', 'MOCK-2'])
    expect(issues[0]?.fields.assignee).toMatchObject({ accountId: '557058:ana', displayName: 'Ana Taylor' })
    expect(issues[0]?.fields.assignee).not.toHaveProperty('emailAddress')
    expect(issues[1]?.fields.assignee).toMatchObject({ emailAddress: 'bo@example.com' })
    expect(issues[0]?.properties).toEqual({ poutine: { taskId: 'task_a' } })
    expect(first.body?.isLast).toBe(false)
    const second = await call('/rest/api/3/search/jql', { method: 'POST', auth, body: { jql: 'project = "MOCK"', nextPageToken: first.body?.nextPageToken } })
    expect((second.body?.issues as Array<{ key: string }>).map((issue) => issue.key)).toEqual(['MOCK-3'])
    expect(second.body?.isLast).toBe(true)
    const labelled = await call('/rest/api/3/search/jql', { method: 'POST', auth, body: { jql: 'project = MOCK AND (labels = x)' } })
    expect((labelled.body?.issues as unknown[]).length).toBe(1)
    expect((await call('/rest/api/3/search/jql', { method: 'POST', auth, body: { jql: 'assignee in membersOf("x")' } })).status).toBe(400)
    // Exact-email user search finds a hidden-email user (without showing the email).
    const found = await call('/rest/api/3/user/search?query=ana%40example.com', { auth })
    expect(found.body).toEqual([expect.objectContaining({ accountId: '557058:ana' })])
    expect(JSON.stringify(found.body)).not.toContain('ana@example.com')
  })

  it('changes status only through workflow transitions', async () => {
    server = await startMockTrackerServer({ jira: { flavor: 'cloud' } })
    const auth = basic(server.jira.accountEmail, server.token)
    const created = await call('/rest/api/3/issue', { method: 'POST', auth, body: { fields: { project: { key: 'MOCK' }, summary: 'New', issuetype: { name: 'Task' } }, properties: [{ key: 'poutine', value: { taskId: 'task_1' } }] } })
    expect(created.status).toBe(201)
    const id = String(created.body?.id)
    expect((await call(`/rest/api/3/issue/${id}`, { method: 'PUT', auth, body: { fields: { status: { name: 'Done' } } } })).status).toBe(400)
    const transitions = await call(`/rest/api/3/issue/${id}/transitions`, { auth })
    expect((transitions.body?.transitions as Array<{ to: { name: string } }>).map((transition) => transition.to.name)).toEqual(['In Progress'])
    expect((await call(`/rest/api/3/issue/${id}/transitions`, { method: 'POST', auth, body: { transition: { id: '41' } } })).status).toBe(400)
    expect((await call(`/rest/api/3/issue/${id}/transitions`, { method: 'POST', auth, body: { transition: { id: '11' } } })).status).toBe(204)
    const issue = await call(`/rest/api/3/issue/${id}?properties=poutine`, { auth })
    expect(issue.body).toMatchObject({ fields: { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }, properties: { poutine: { taskId: 'task_1' } } })
  })
})

describe('mock Jira Data Center (REST v2)', () => {
  it('needs a bearer PAT, reports a Server deployment and has no REST v3', async () => {
    server = await startMockTrackerServer({ jira: { flavor: 'datacenter', users: [{ id: 'jdoe', displayName: 'Jane Doe', email: 'jane@example.com' }] } })
    const auth = `Bearer ${server.token}`
    expect((await call('/rest/api/2/serverInfo', { auth: basic('x', server.token) })).status).toBe(401)
    expect((await call('/rest/api/2/serverInfo', { auth })).body).toMatchObject({ deploymentType: 'Server' })
    expect((await call('/rest/api/3/serverInfo', { auth })).status).toBe(404)
    server.jira.seedIssue({ summary: 'Wiki', description: 'h1. Title', assigneeId: 'jdoe' })
    const page = await call('/rest/api/2/search', { method: 'POST', auth, body: { jql: 'project = MOCK', startAt: 0, maxResults: 10 } })
    expect(page.body).toMatchObject({ startAt: 0, total: 1 })
    expect((page.body?.issues as Array<{ fields: unknown }>)[0]?.fields).toMatchObject({ description: 'h1. Title', assignee: { name: 'jdoe', emailAddress: 'jane@example.com' } })
    expect((await call('/rest/api/2/user/search?username=jane%40example.com', { auth })).body).toEqual([expect.objectContaining({ name: 'jdoe' })])
  })

  it('filters by updated >= in UTC minutes', async () => {
    server = await startMockTrackerServer({ jira: { flavor: 'datacenter', clockStart: '2026-01-01T00:00:00.000Z' } })
    const auth = `Bearer ${server.token}`
    server.jira.seedIssue({ summary: 'old' })
    const newer = server.jira.seedIssue({ summary: 'new' })
    const since = new Date(newer.updated).toISOString()
    const stamp = `${since.slice(0, 10).replaceAll('-', '/')} ${since.slice(11, 16)}`
    const page = await call('/rest/api/2/search', { method: 'POST', auth, body: { jql: `project = MOCK AND updated >= "${stamp}"` } })
    expect((page.body?.issues as Array<{ fields: { summary: string } }>).map((issue) => issue.fields.summary)).toEqual(['new'])
  })
})
