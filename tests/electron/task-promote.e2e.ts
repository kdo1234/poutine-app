import { expect, test } from './electronTest'
import { launchPoutine, openListRow, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'
import { findVaultFile, vaultFolderFiles } from './vaultFiles'

let app: PoutineApp

test.beforeEach(async () => {
  app = await launchPoutine({ vault: 'seeded' })
})

test.afterEach(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

test('a task created from the sidebar is saved to task/', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Create task from sidebar' }).click()
  const panel = page.getByRole('region', { name: 'New task' })
  await panel.getByRole('textbox', { name: 'Name' }).fill('Plan the team retro')
  // The panel (and its tab) is renamed after the task once the name is typed.
  await page.getByRole('region', { name: 'Plan the team retro' }).getByRole('checkbox', { name: 'Urgent' }).check()

  await expect.poll(() => findVaultFile(app.vaultPath!, 'task', /^name = "Plan the team retro"$/mu)?.text ?? '', { timeout: 15_000 })
    .toMatch(/^urgent = true$/mu)
  expect(findVaultFile(app.vaultPath!, 'task', /^name = "Plan the team retro"$/mu)?.text ?? '').toMatch(/^urgent = true$/mu)
})

test('Promote to task turns the checklist item under the caret into a linked task', async () => {
  const { page } = app
  const tasksBefore = Object.keys(vaultFolderFiles(app.vaultPath!, 'task'))
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  await openListRow(page, 'Launch checklist')
  const panel = page.getByRole('region', { name: 'Launch checklist' })
  const editor = panel.getByRole('textbox', { name: 'Note body' })
  const item = editor.getByRole('checkbox', { name: 'Publish the release notes' })
  // Caret inside the item's text (not on its box, which would toggle it).
  await item.getByText('Publish the release notes').click()
  // Nothing but the test may type here: the item text is still exact when it is promoted.
  // (A key typed in another app once landed here, a stray "e" in the item, because
  // the test window took keyboard focus; test windows now never do: POUTINE_WINDOW_INACTIVE.)
  await expect(item).toHaveText('Publish the release notes')
  await panel.getByRole('button', { name: 'Promote to task' }).click()

  await expect.poll(() => findVaultFile(app.vaultPath!, 'task', /^name = "Publish the release notes"$/mu)?.name ?? '', { timeout: 15_000 })
    .toMatch(/^task_[a-z0-9_]+\.toml$/u)
  const created = findVaultFile(app.vaultPath!, 'task', /^name = "Publish the release notes"$/mu)!
  expect(tasksBefore).not.toContain(created.name)
  const taskId = created.name.replace(/\.toml$/u, '')
  // The note's checklist line now carries a link to the new task.
  await expect.poll(() => findVaultFile(app.vaultPath!, 'note', /Launch checklist/u)?.text ?? '', { timeout: 15_000 })
    .toMatch(new RegExp(`^[-*] \\[ \\] .*Publish the release notes.*${taskId}`, 'mu'))
})
