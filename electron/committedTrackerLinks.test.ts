import { describe, expect, it } from 'vitest'
import { committedTrackerMirrorSites } from './committedTrackerLinks'

const committed = JSON.stringify({
  format: 'poutine.tracker-mirror.v1',
  links: [{
    id: 'mirror_abc',
    tracker: 'jira',
    siteUrl: 'https://jira.example',
    external: { projectKey: 'P' },
    poutineProjectId: 'project_1',
    runsOnDeviceId: 'device',
    createdAt: '2020-01-01T00:00:00.000Z',
  }],
})

describe('committedTrackerMirrorSites (SEC-1)', () => {
  it('reads tracker hosts from the committed file and ignores a vault whose show fails', async () => {
    const calls: string[][] = []
    const sites = await committedTrackerMirrorSites(['/vault/one', '/vault/two'], async (root, args) => {
      calls.push([root, ...args])
      return root.endsWith('one') ? { code: 0, stdout: committed } : { code: 128, stdout: '' }
    })
    expect(calls).toEqual([
      ['/vault/one', 'show', 'HEAD:settings/tracker-mirror.json'],
      ['/vault/two', 'show', 'HEAD:settings/tracker-mirror.json'],
    ])
    expect(sites).toEqual(['https://jira.example'])
  })
})
