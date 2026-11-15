import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { startMockTrackerServer } from '../../src/test/mockTracker/mockTrackerServer'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'
import { addTrackerLink } from './trackerMirrorSteps'

// J2: link a Poutine project to the in-repo mock Jira Cloud from Settings — never a
// real Jira. Signing in with account email + API token goes through the main-process
// relay (Basic auth), the flavour is detected from serverInfo, the project's tasks
// become issues (status through workflow transitions, the Poutine task id as an
// entity property), the issues become tasks, and a Jira user whose email is hidden
// becomes a person keyed by the accountId. A second "Sync now" writes nothing.
test('linking a project to Jira Cloud mirrors tasks both ways', async () => {
  const tracker = await startMockTrackerServer({
    token: 'e2e-jira-token',
    jira: { flavor: 'cloud', users: [{ id: '557058:sam', displayName: 'Sam Gardener', email: 'sam@example.com' }] },
  })
  tracker.jira.seedIssue({ summary: 'Turn the compost from Jira', status: 'In Progress', priority: 'Highest', assigneeId: '557058:sam' })
  tracker.jira.seedIssue({ summary: 'Mend the fence from Jira' })
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const { page } = app
    const section = await addTrackerLink(page, {
      tracker: 'jira',
      address: tracker.url,
      project: 'MOCK',
      poutineProject: 'project_demo_garden',
      token: 'e2e-jira-token',
      accountEmail: tracker.jira.accountEmail,
    })

    const row = section.getByRole('listitem', { name: /Community garden ↔ Jira Mock project \(MOCK\)/u })
    await expect(row.getByText('Up to date')).toBeVisible({ timeout: 30_000 })

    // The garden project's two tasks became issues carrying their Poutine ids…
    await expect.poll(() => tracker.jira.issues().filter((issue) => String((issue.properties.poutine as { taskId?: string } | undefined)?.taskId ?? '').startsWith('task_demo_')).length).toBe(2)
    // …an open task walked the workflow to In Progress…
    expect(tracker.jira.issues().find((issue) => issue.summary === 'Order tomato seeds')?.statusId).toBe('3')
    // …and the two issues became garden tasks in the vault.
    const vault = app.vaultPath ?? ''
    const read = (folder: string) => readdirSync(join(vault, folder)).map((name) => readFileSync(join(vault, folder, name), 'utf8'))
    await expect.poll(() => read('task').filter((text) => text.includes('from Jira') && text.includes('project_demo_garden')).length).toBe(2)
    expect(read('task').find((text) => text.includes('Turn the compost'))).toMatch(/urgent = true/u)
    // Sam's email is hidden on Cloud: a person keyed by the accountId holds the task.
    await expect.poll(() => read('person').find((text) => text.includes('firstName = "Sam"')) ?? '').toContain('jira-127_0_0_1_')
    // The link records the detected flavour; the token stays out of the vault.
    const links = readFileSync(join(vault, 'settings/tracker-mirror.json'), 'utf8')
    expect(links).toContain('"flavor": "cloud"')
    expect(links).not.toContain('e2e-jira-token')

    // A second "Sync now" with nothing changed only reads Jira.
    tracker.clearRequestLog()
    await row.getByRole('button', { name: 'Sync now' }).click()
    await expect.poll(() => tracker.requestLog().some((entry) => entry.path.includes('/search/jql'))).toBe(true)
    await expect(row.getByRole('button', { name: 'Sync now' })).toBeEnabled()
    expect(tracker.requestLog().filter((entry) => entry.method !== 'GET' && !entry.path.includes('/search/jql'))).toEqual([])
  } finally {
    await app.close()
    await tracker.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
