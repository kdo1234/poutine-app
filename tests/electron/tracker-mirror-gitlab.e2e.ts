import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { startMockGitLabServer } from '../../src/test/mockTracker/mockGitLabServer'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'
import { addTrackerLink } from './trackerMirrorSteps'

// Link a Poutine project to a GitLab project from Settings — the mock GitLab (a non-admin's
// view of REST v4), never a real GitLab here (`npm run tracker:gitlab:live` covers that). The
// personal access token goes to the profile's secret store and every request runs through the
// main-process relay on Chromium's network stack; the garden tasks become issues (status label,
// hidden marker), the issues become garden tasks. GitLab shows no emails, so an assignee stays
// unmapped (reported, kept on GitLab) until Settings → People maps the GitLab user to a Poutine
// person by picking them; then the next sync assigns the task, and a mapped Poutine assignee is
// pushed by GitLab user id. A final "Sync now" writes nothing.
test('linking a project to GitLab mirrors tasks both ways and maps people by GitLab user id', async () => {
  const gitlab = await startMockGitLabServer({
    token: 'e2e-gitlab-pat',
    users: [
      { id: 1, username: 'garden-bot', name: 'Garden Bot', email: 'garden-bot@example.com' },
      { id: 13, username: 'morgan', name: 'Morgan Sample', email: 'morgan.private@example.com' },
      { id: 14, username: 'riley', name: 'Riley Example', email: 'riley.private@example.com' },
    ],
  })
  const compost = gitlab.seedIssue({ title: 'Turn the compost from GitLab', labels: ['status::in-progress', 'priority::high'], assigneeIds: [13] })
  gitlab.seedIssue({ title: 'Mend the fence from GitLab' })
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const { page } = app
    const section = await addTrackerLink(page, { tracker: 'gitlab', address: gitlab.url, project: gitlab.projectPath, poutineProject: 'project_demo_garden', token: 'e2e-gitlab-pat' })

    const row = section.getByRole('listitem', { name: /Community garden ↔ GitLab mock-group\/mock-project \(42\)/u })
    await expect(row.getByText('Up to date')).toBeVisible({ timeout: 30_000 })
    // GitLab shows no email for Morgan's account: reported, not guessed from the name.
    await expect(row.getByText(/GitLab user Morgan Sample \(@morgan\) is not mapped/u)).toBeVisible()

    // The garden tasks became issues carrying their Poutine ids; the open one has the status label…
    await expect.poll(() => gitlab.issues().filter((issue) => issue.description.includes('<!-- poutine:task_demo_')).length).toBe(2)
    expect(gitlab.issues().find((issue) => issue.title === 'Order tomato seeds')?.labels).toContain('status::in-progress')
    // …and the issues became garden tasks; Morgan stays on the GitLab issue.
    const vault = app.vaultPath ?? ''
    const read = (folder: string) => readdirSync(join(vault, folder)).map((name) => readFileSync(join(vault, folder, name), 'utf8'))
    const compostTask = () => read('task').find((text) => text.includes('Turn the compost from GitLab')) ?? ''
    await expect.poll(() => read('task').filter((text) => text.includes('from GitLab') && text.includes('project_demo_garden')).length).toBe(2)
    expect(compostTask()).toMatch(/urgent = true/u)
    expect(compostTask()).not.toMatch(/^assignees\b/mu)
    expect(gitlab.issue(compost.iid)?.assigneeIds).toEqual([13])
    const links = readFileSync(join(vault, 'settings/tracker-mirror.json'), 'utf8')
    expect(links).toContain('"projectKey": "42"')
    expect(links).toContain('"projectPath": "mock-group/mock-project"')
    expect(links).not.toContain('e2e-gitlab-pat')

    // People: map GitLab's Morgan and Riley by picking the Poutine people.
    await row.getByRole('button', { name: 'People' }).click()
    const people = row.getByRole('list', { name: 'GitLab project people' })
    for (const [member, person] of [['Morgan Sample', 'Morgan'], ['Riley Example', 'Riley']] as const) {
      await people.getByRole('combobox', { name: `Poutine person for ${member}` }).or(people.getByLabel(`Poutine person for ${member}`)).first().click()
      await page.keyboard.type(person)
      await page.getByRole('option', { name: new RegExp(`${person} (Sample|Example)`, 'u') }).click()
      await expect(people.getByRole('listitem', { name: member }).getByRole('button', { name: 'Unmap' })).toBeVisible({ timeout: 15_000 })
    }
    const personText = (id: string) => readFileSync(join(vault, 'person', `${id}.toml`), 'utf8')
    expect(personText('person_demo_morgan')).toMatch(/trackerAccounts = \["gitlab-127_0_0_1_\d+:13"\]/u)
    expect(personText('person_demo_riley')).toMatch(/trackerAccounts = \["gitlab-127_0_0_1_\d+:14"\]/u)

    // The next sync assigns Morgan to the compost task and pushes Riley (by GitLab id) to the seeds issue.
    await row.getByRole('button', { name: 'Sync now' }).click()
    await expect.poll(compostTask, { timeout: 30_000 }).toMatch(/^assignees = \["person_demo_morgan"\]$/mu)
    await expect.poll(() => gitlab.issues().find((issue) => issue.title === 'Order tomato seeds')?.assigneeIds).toEqual([14])
    expect(gitlab.issue(compost.iid)?.assigneeIds).toEqual([13])

    // A final "Sync now" with nothing changed only reads GitLab.
    await expect(row.getByRole('button', { name: 'Sync now' })).toBeEnabled()
    gitlab.clearRequestLog()
    await row.getByRole('button', { name: 'Sync now' }).click()
    await expect.poll(() => gitlab.requestLog().some((entry) => entry.method === 'GET' && entry.path.includes('/issues?'))).toBe(true)
    await expect(row.getByRole('button', { name: 'Sync now' })).toBeEnabled()
    expect(gitlab.requestLog().filter((entry) => entry.method !== 'GET')).toEqual([])
  } finally {
    await app.close()
    await gitlab.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
