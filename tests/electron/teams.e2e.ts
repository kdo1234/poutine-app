import { expect, test } from './electronTest'
import { deviceIndexRows, launchPoutine, openListRow, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'
import { findVaultFile } from './vaultFiles'

let app: PoutineApp

test.beforeEach(async () => {
  app = await launchPoutine({ vault: 'seeded' })
})

test.afterEach(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

test('a team created from the sidebar is saved to team/ with its name and members, and can own a task', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Create team from sidebar' }).click()
  // New opens a draft (CFG-B1c): nothing is written until the first edit, so the file appears once the name is typed.
  const panel = page.getByRole('region', { name: 'New team' })
  await panel.getByRole('textbox', { name: 'Name' }).fill('Launch crew')
  await expect.poll(() => findVaultFile(app.vaultPath!, 'team', /poutine\.team\.v1/u)?.name ?? '', { timeout: 15_000 })
    .toMatch(/^team_[a-z0-9]+\.md$/u)
  const teamId = findVaultFile(app.vaultPath!, 'team', /poutine\.team\.v1/u)!.name.replace(/\.md$/u, '')
  const named = page.getByRole('region', { name: 'Launch crew' })
  await named.getByRole('button', { name: 'Add Members' }).click()
  // The chooser's own search field takes focus a frame after the click: keys typed before that are lost.
  await expect(page.getByRole('combobox', { name: 'Search Members' })).toBeFocused()
  await page.keyboard.type('Alex')
  await page.getByRole('option', { name: /Alex Example/u }).click()

  await expect.poll(() => findVaultFile(app.vaultPath!, 'team', /Launch crew/u)?.text ?? '', { timeout: 15_000 })
    .toMatch(/^members = \["person_demo_alex"\]$/mu)

  // The Teams picker lists teams from the device index, which takes the saved rename a moment after the file is written
  // (longer under a full run): wait for the index to hold the name, the picker's own source, before opening the picker.
  await expect.poll(() => JSON.stringify(deviceIndexRows(app, 'SELECT * FROM "team"') ?? []), { timeout: 15_000 }).toContain('Launch crew')

  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await openListRow(page, 'Collect changelog entries')
  const task = page.getByRole('region', { name: 'Collect changelog entries' })
  await task.getByRole('button', { name: 'Add Teams' }).click()
  await expect(page.getByRole('combobox', { name: 'Search Teams' })).toBeFocused()
  await page.keyboard.type('Launch')
  await page.getByRole('option', { name: /Launch crew/u }).click()

  await expect.poll(() => findVaultFile(app.vaultPath!, 'task', /Collect changelog entries/u)?.text ?? '', { timeout: 15_000 })
    .toMatch(new RegExp(`^assigneeTeams = \\["${teamId}"\\]$`, 'mu'))
})
