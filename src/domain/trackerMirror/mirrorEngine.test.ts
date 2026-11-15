import { describe, expect, it } from 'vitest'
import { runMirrorLink } from './mirrorEngine'
import { noMirrorTeams, type MirrorPeoplePort, type MirrorTaskStore } from './mirrorPorts'
import { emptyMirrorRunCounts, type MirrorLink, type TrackerConnector } from './mirrorTypes'

/**
 * The engine's own stop rule (READ-2). Connector runs live with the connector,
 * in src/services/trackerMirror.
 */
describe('mirrorEngine', () => {
  it('stops before any write when the mirror records cannot be read', async () => {
    let saved = false
    let listed = false
    const link: MirrorLink = {
      id: 'mirror_one',
      tracker: 'mock',
      siteUrl: 'https://tracker.example',
      external: { projectKey: 'MOCK' },
      poutineProjectId: 'project_alpha',
      enabled: true,
      createdAt: '2026-09-01T00:00:00.000Z',
    }
    const notCalled = async () => { throw new Error('not called') }
    const connector: TrackerConnector = {
      tracker: 'mock',
      capabilities: { fields: ['title'], incremental: true, teams: false },
      describeProject: notCalled,
      listItems: notCalled,
      createItem: notCalled,
      getItem: notCalled,
      findCreatedItem: notCalled,
      updateItem: notCalled,
      archiveItem: notCalled,
      unarchiveItem: notCalled,
    }
    const tasks: MirrorTaskStore = {
      listProjectTasks: async () => { listed = true; return [] },
      readTask: notCalled,
      createTask: notCalled,
      patchTask: notCalled,
    }
    const people: MirrorPeoplePort = {
      emailForPerson: async () => null,
      findPersonByEmail: async () => null,
      personForAssignee: async () => null,
    }
    const summary = await runMirrorLink({
      link,
      connector,
      tasks,
      people,
      teams: noMirrorTeams,
      inbox: { openConflictIds: async () => new Set(), record: async () => undefined },
      records: {
        load: async () => { throw new Error('unreadable') },
        save: async () => { saved = true },
      },
      now: () => new Date('2026-09-27T10:00:00.000Z'),
    })
    expect(summary.errorCode).toBe('error')
    expect(summary.error).toContain('could not be read')
    expect(summary.error).toContain('unreadable')
    expect(summary.finishedAt).toBe('2026-09-27T10:00:00.000Z')
    expect(summary.counts).toEqual(emptyMirrorRunCounts())
    expect(saved).toBe(false)
    expect(listed).toBe(false)
  })
})
