import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { startMockTrackerServer } from '../../src/test/mockTracker/mockTrackerServer'
import { vaultFilePaths } from './vaultFiles'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'
import { addTrackerLink } from './trackerMirrorSteps'

// J1: link a Poutine project to the in-repo mock tracker from Settings and let the
// mirror run — never a real Jira or Asana. The token goes to the profile's secret
// store (mock keychain), the tracker gets the project's tasks, the vault gets the
// tracker's items, and the link lives in the synced vault settings.
test('linking a project to a tracker mirrors tasks both ways', async () => {
  const tracker = await startMockTrackerServer({ token: 'e2e-mock-token' })
  tracker.seedItem({ title: 'Buy compost from the tracker' })
  tracker.seedItem({ title: 'Fix the gate from the tracker', status: 'in_progress', priority: 'high' })
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const { page } = app
    await page.evaluate(() => { localStorage.setItem('poutine.trackerMirror.mockTracker', '1') })
    const section = await addTrackerLink(page, { tracker: 'mock', address: tracker.url, project: 'MOCK', poutineProject: 'project_demo_garden', token: 'e2e-mock-token' })

    const row = section.getByRole('listitem', { name: /Community garden ↔ Mock tracker Mock project \(MOCK\)/u })
    await expect(row.getByText('Up to date')).toBeVisible({ timeout: 30_000 })

    // The garden project's two tasks reached the tracker with their Poutine markers…
    await expect.poll(() => tracker.items().filter((item) => item.externalRef?.startsWith('task_demo_')).length).toBe(2)
    // …and the tracker's two items became garden tasks in the vault.
    const vault = app.vaultPath ?? ''
    const taskFiles = () => readdirSync(join(vault, 'task')).map((name) => readFileSync(join(vault, 'task', name), 'utf8'))
    await expect.poll(() => taskFiles().filter((text) => text.includes('from the tracker') && text.includes('project_demo_garden')).length).toBe(2)
    expect(taskFiles().find((text) => text.includes('Fix the gate'))).toMatch(/urgent = true/u)
    // The link is in the synced settings; the token is not in the vault.
    const links = readFileSync(join(vault, 'settings/tracker-mirror.json'), 'utf8')
    expect(links).toContain('"projectKey": "MOCK"')
    expect(links).not.toContain('e2e-mock-token')
    expect(JSON.stringify(vaultFilePaths(vault))).not.toContain('.secret')

    // A second "Sync now" with nothing changed writes nothing to the tracker.
    tracker.clearRequestLog()
    await row.getByRole('button', { name: 'Sync now' }).click()
    await expect.poll(() => tracker.requestLog().some((entry) => entry.method === 'GET' && entry.path.includes('/items'))).toBe(true)
    await expect(row.getByRole('button', { name: 'Sync now' })).toBeEnabled()
    expect(tracker.requestLog().filter((entry) => entry.method !== 'GET')).toEqual([])
  } finally {
    await app.close()
    await tracker.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
