import { recordWithDefaults } from '../newRecord'
import { describe, expect, it } from 'vitest'
import type { TaskRecord } from '../types'
import { noMirrorTeams, type MirrorPeoplePort } from './mirrorPorts'
import { canonicalLocalTask, canonicalRemoteItem, poutineAssigneesFromTokens, poutineTaskPatch, remoteAssigneesFromTokens } from './mirrorPoutineFields'
import type { MirrorLink } from './mirrorTypes'

const people = {} as MirrorPeoplePort
const now = new Date(2026, 9, 12, 21, 30)

function task(patch: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_1', name: 'Mirrored', status: 'new', assignees: [], urgent: false,
    createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z',
    ...patch,
  })
}

describe('poutineTaskPatch status → completedAt (task save transforms)', () => {
  it('stamps the local day when the tracker completes the task', async () => {
    expect((await poutineTaskPatch({ status: 'done' }, task(), { people, unmirroredAssignees: [], now })).completedAt).toBe('2026-10-12')
  })

  it('keeps an earlier completion date and clears it on reopen', async () => {
    const done = task({ status: 'done', completedAt: '2026-09-01' })
    expect((await poutineTaskPatch({ status: 'done' }, done, { people, unmirroredAssignees: [], now })).completedAt).toBe('2026-09-01')
    const reopened = await poutineTaskPatch({ status: 'open' }, done, { people, unmirroredAssignees: [], now })
    expect(reopened).toHaveProperty('completedAt', undefined)
  })

  it('never assigns the mirror runner when the tracker moves an unassigned task to in progress', async () => {
    const patch = await poutineTaskPatch({ status: 'open' }, task(), { people, unmirroredAssignees: [], now })
    expect(patch).not.toHaveProperty('assignees')
  })
})

describe('unmapped tracker users (trackers whose people are mapped by hand, GitLab)', () => {
  const link = { id: 'mirror_g', tracker: 'gitlab', siteUrl: 'https://gitlab.corp.example', external: { projectKey: '42' }, poutineProjectId: 'project_a', enabled: true, createdAt: '' } satisfies MirrorLink
  const port: MirrorPeoplePort = {
    emailForPerson: (id) => Promise.resolve(id === 'person_ana' ? 'ana@example.com' : null),
    findPersonByEmail: (email) => Promise.resolve(email === 'ana@example.com' ? 'person_ana' : null),
    personForAssignee: () => Promise.reject(new Error('never creates a person for an unmapped user')),
    personForAccount: () => null,
  }

  it('S28: mirrors a skipped occurrence as skipped, never as done (the connector marks the closed item)', async () => {
    const deps = { people: port, teams: noMirrorTeams, link, teamsSupported: false }
    const skipped = await canonicalLocalTask(task({ status: 'skipped', archived: true }), deps)
    expect(skipped.values).toMatchObject({ status: 'skipped', archived: true })
    expect((await canonicalLocalTask(task({ status: 'open' }), deps)).values.status).toBe('open')
  })

  it('reads a user no person holds as an unmapped token, never as a person', async () => {
    const item = { externalId: '42:1', updated: '', archived: false, fields: { assignees: [{ kind: 'person' as const, externalId: '13', displayName: 'Cy Diaz' }] } }
    expect((await canonicalRemoteItem(item, { teams: noMirrorTeams, link, people: port, unknownAccounts: 'mapping' })).assignees).toEqual(['unmapped:13'])
    expect(await poutineAssigneesFromTokens(['unmapped:13'], { people: port, link })).toEqual([])
  })

  it('carries unmapped base tokens on the Poutine side after the task\'s own people, within the person limit, and pushes them back', async () => {
    const deps = { people: port, teams: noMirrorTeams, link, teamsSupported: false, baseAssignees: ['unmapped:13'] }
    expect((await canonicalLocalTask(task({ assignees: [] }), deps)).values.assignees).toEqual(['unmapped:13'])
    expect((await canonicalLocalTask(task({ assignees: ['person_ana'] }), deps)).values.assignees).toEqual(['email:ana@example.com', 'unmapped:13'])
    // One assignee: the Poutine assignment replaces the unmapped GitLab user.
    expect((await canonicalLocalTask(task({ assignees: ['person_ana'] }), { ...deps, maxPersonAssignees: 1 })).values.assignees).toEqual(['email:ana@example.com'])
    expect(await remoteAssigneesFromTokens(['unmapped:13'], { teams: noMirrorTeams, link, people: port })).toEqual([{ kind: 'person', externalId: '13' }])
  })
})
