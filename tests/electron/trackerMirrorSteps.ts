import type { Locator, Page } from '@playwright/test'

/** Settings → Tracker mirror → Add link, filled and saved; returns the Tracker mirror section.
 *  Jira also fills Account email before the token. */
export async function addTrackerLink(page: Page, link: { tracker: string; address: string; project: string; poutineProject: string; token: string; accountEmail?: string }): Promise<Locator> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const section = page.getByRole('region', { name: 'Tracker mirror' })
  await section.scrollIntoViewIfNeeded()
  await section.getByRole('button', { name: 'Add link' }).click()
  await section.getByLabel('Tracker', { exact: true }).selectOption(link.tracker)
  await section.getByLabel('Tracker address').fill(link.address)
  await section.getByLabel('Tracker project').fill(link.project)
  await section.getByLabel('Poutine project').selectOption(link.poutineProject)
  if (link.accountEmail !== undefined) await section.getByLabel('Account email').fill(link.accountEmail)
  await section.getByLabel('Access token').fill(link.token)
  await section.getByRole('button', { name: 'Save link' }).click()
  return section
}
