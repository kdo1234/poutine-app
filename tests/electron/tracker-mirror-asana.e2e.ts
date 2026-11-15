import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { startMockAsanaServer } from '../../src/test/mockTracker/mockAsanaServer'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'
import { addTrackerLink } from './trackerMirrorSteps'

// J3: link a Poutine project to an Asana project from Settings — the mock Asana
// server, never a real Asana. Asana is offered in every build (no mock opt-in);
// the personal access token goes to the profile's secret store through the
// tracker relay, the garden tasks become Asana tasks, the Asana tasks become
// garden tasks, and a second "Sync now" writes nothing.
test('linking a project to Asana mirrors tasks both ways', async () => {
  const asana = await startMockAsanaServer({ token: 'e2e-asana-pat', users: [{ gid: '1200000000000002', email: 'demo@example.com', name: 'Demo User' }] })
  asana.seedTask({ name: 'Order seeds from Asana', section: 'To do' })
  asana.seedTask({ name: 'Paint the shed from Asana', section: 'Doing', due_on: '2026-10-10' })
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const { page } = app
    const section = await addTrackerLink(page, {
      tracker: 'asana',
      address: asana.url,
      project: `https://app.asana.com/0/${asana.projectGid}/list`,
      poutineProject: 'project_demo_garden',
      token: 'e2e-asana-pat',
    })

    const row = section.getByRole('listitem', { name: /Community garden ↔ Asana Mock Asana project/u })
    await expect(row.getByText('Up to date')).toBeVisible({ timeout: 30_000 })

    // The garden project's tasks reached Asana with their Poutine markers…
    await expect.poll(() => asana.tasks().filter((task) => task.external?.data.startsWith('task_demo_')).length).toBe(2)
    // …and the Asana tasks became garden tasks in the vault.
    const vault = app.vaultPath ?? ''
    const taskFiles = () => readdirSync(join(vault, 'task')).map((name) => readFileSync(join(vault, 'task', name), 'utf8'))
    await expect.poll(() => taskFiles().filter((text) => text.includes('from Asana') && text.includes('project_demo_garden')).length).toBe(2)
    expect(taskFiles().find((text) => text.includes('Paint the shed'))).toMatch(/2026-10-10/u)
    const links = readFileSync(join(vault, 'settings/tracker-mirror.json'), 'utf8')
    expect(links).toContain(`"projectKey": "${asana.projectGid}"`)
    expect(links).not.toContain('e2e-asana-pat')

    // A second "Sync now" with nothing changed writes nothing to Asana.
    asana.clearRequestLog()
    await row.getByRole('button', { name: 'Sync now' }).click()
    await expect.poll(() => asana.requestLog().some((entry) => entry.method === 'GET' && entry.path.startsWith('/api/1.0/tasks?'))).toBe(true)
    await expect(row.getByRole('button', { name: 'Sync now' })).toBeEnabled()
    expect(asana.requestLog().filter((entry) => entry.method !== 'GET')).toEqual([])
  } finally {
    await app.close()
    await asana.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
