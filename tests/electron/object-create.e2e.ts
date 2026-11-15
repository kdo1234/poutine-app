import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'
import { resetWorkspace, sidebarCreateLabels, sidebarLists } from './ux-audit/surfaces'

// Every sidebar "+" does something: it opens the new object's panel, or — for an
// source — asks for the file (the harness records and cancels the native
// open panel: electron/nativeDialogGuard.ts). Cancel on New Source writes nothing.

let app: PoutineApp

test.beforeAll(async () => {
  app = await launchPoutine({ vault: 'seeded' })
  await app.page.getByRole('button', { name: 'Close Tabs', exact: true }).waitFor()
})

test.afterAll(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

for (const list of sidebarLists) {
  const label = sidebarCreateLabels[list]
  test(`sidebar "+" for ${list} creates or asks for a ${label}`, async () => {
    const { page } = app
    // Start from no tabs (the startup Welcome tab can arrive after the first reset).
    await expect.poll(async () => { await resetWorkspace(page); return await page.getByRole('tab').count() }).toBe(0)
    const dialogsBefore = app.nativeDialogs().length
    const plus = page.getByRole('button', { name: `Create ${label} from sidebar` })
    await plus.scrollIntoViewIfNeeded()
    await plus.click()
    if (list === 'Sources') {
      await expect.poll(() => app.nativeDialogs().slice(dialogsBefore).map((dialog) => dialog.title)).toEqual(['Choose a file to attach'])
      expect(app.nativeDialogs().slice(dialogsBefore).map((dialog) => dialog.title)).toEqual(['Choose a file to attach'])
      return
    }
    // A new tab (the new object's panel) appeared in the empty workspace.
    await expect.poll(async () => await page.getByRole('tab').count()).toBeGreaterThan(0)
    expect(await page.getByRole('tab').count()).toBeGreaterThan(0)
  })
}

test('the Sources list "New source" button and the palette command ask for a file', async () => {
  const { page } = app
  await resetWorkspace(page)
  const before = app.nativeDialogs().length
  const sources = page.locator('div.sidebar').getByRole('button', { name: 'Sources', exact: true })
  await sources.scrollIntoViewIfNeeded()
  await sources.click()
  await page.getByRole('button', { name: 'New source' }).click()
  await expect.poll(() => app.nativeDialogs().length).toBe(before + 1)
  await page.getByRole('button', { name: 'Open command palette' }).click()
  await page.getByRole('combobox', { name: 'Search commands' }).fill('New Source')
  await page.getByRole('option', { name: /^New Source/u }).click()
  await expect.poll(() => app.nativeDialogs().length).toBe(before + 2)
  expect(app.nativeDialogs().length).toBe(before + 2)
})
