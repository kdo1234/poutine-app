import type { Page } from '@playwright/test'
import { expect, test } from './electronTest'
import { errorNoticeReport, launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'
import { desktopLayoutLintExceptions } from './layoutLintExceptions'
import { clickSidebar, openRow, resetWorkspace } from './ux-audit/surfaces'
import { formatLayoutFindings, lintLayout } from '../support/layoutLint'

// Deterministic regressions for bugs the random UI walk found (agent-walk.e2e.ts). Each test
// replays the shortest form of a failing walk's step trace (seed noted per test) and asserts
// the check that walk failed: the layout lint on the resulting screen.

let app: PoutineApp

test.beforeAll(async () => {
  app = await launchPoutine({ vault: 'seeded' })
  await app.page.setViewportSize({ width: 1024, height: 700 })
  await app.page.getByRole('button', { name: 'Close Tabs', exact: true }).waitFor({ timeout: 30_000 })
})

test.afterAll(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

async function lint(page: Page, scope?: string) {
  await page.mouse.move(1, 1)
  await page.waitForTimeout(400)
  const findings = await lintLayout(page, { axe: false, ignore: desktopLayoutLintExceptions, ...(scope ? { scope } : {}) })
  const report = formatLayoutFindings(findings)
  // A layer over the controls is often an error notice: name what threw (S31f).
  return findings.some((finding) => finding.kind === 'occluded') ? `${report}\n${await errorNoticeReport(app)}` : report
}

test('walk seed 2: five sidebar sections in a 1024 px window keep every panel wide enough for its toolbar', async () => {
  const { page } = app
  await resetWorkspace(page)
  for (const section of ['Transcripts', 'Notes', 'Search', 'Tasks']) await clickSidebar(page, section)
  // Past what fits at the minimum group width, a section joins the rightmost group.
  const widths = await page.locator('.workspace-tab-group').evaluateAll((groups) => groups.map((group) => Math.round(group.getBoundingClientRect().width)))
  expect(Math.min(...widths), `group widths ${widths.join(', ')}`).toBeGreaterThanOrEqual(230)
  expect(await lint(page)).toBe('')
})

test('walk seed 3: a calendar in a narrow group hyphenates its day summaries instead of cutting them', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  await clickSidebar(page, 'Notes')
  await clickSidebar(page, 'Calendar')
  const panel = page.locator('.workspace-tab-panel:not([hidden])').filter({ has: page.locator('.calendar-grid') }).last()
  await expect(panel).toBeVisible()
  // The seeded transcript's day (Sep 5, 2026) carries "1 transcript": show September 2026.
  const now = new Date()
  const monthsAway = (now.getFullYear() - 2026) * 12 + now.getMonth() - 8
  for (let step = 0; step < Math.abs(monthsAway); step += 1) {
    await panel.getByRole('button', { name: monthsAway > 0 ? 'Previous month' : 'Next month' }).click()
  }
  await expect(panel.getByText(/transcript/u).first()).toBeVisible()
  expect(await lint(page)).toBe('')
})

test('walk seed 3: the find bar in a panel title row stays clear of the More actions button', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  await openRow(page, 'Write the release notes')
  await page.getByRole('region', { name: 'Write the release notes' }).click({ position: { x: 20, y: 200 } })
  await page.keyboard.press('ControlOrMeta+f')
  await expect(page.getByRole('textbox', { name: 'Find in tab' })).toBeVisible()
  expect(await lint(page, '.workspace-tab-panel:not([hidden]) .panel-title-row')).toBe('')
  expect(await lint(page)).toBe('')
  await page.keyboard.press('Escape')
})

test('walk seed 4: the More actions menu of a note is drawn above the note\'s formatting toolbar', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Notes')
  await openRow(page, 'Launch checklist')
  await page.getByRole('region', { name: 'Launch checklist' }).getByRole('button', { name: 'More actions' }).click()
  await expect(page.getByRole('menu')).toBeVisible()
  expect(await lint(page, '[role="menu"]')).toBe('')
  await page.keyboard.press('Escape')
})

test('walk seed 8: a paper\'s Project field holding a long unmatched value stays clear of More actions', async () => {
  const { page } = app
  await resetWorkspace(page)
  // Seed 8's steps 2–9: a new paper, Notes, People, a new person and transcript, text typed
  // into the paper's Project field (no match, no Enter), then focus moved to another group.
  await page.getByRole('button', { name: 'Create paper from sidebar' }).click()
  const paper = page.locator('.workspace-tab-panel:not([hidden])').filter({ has: page.getByRole('button', { name: 'View Drawing' }) })
  await clickSidebar(page, 'Notes')
  await clickSidebar(page, 'People')
  for (const create of ['Create person from sidebar', 'Create transcript from sidebar']) {
    const button = page.getByRole('button', { name: create })
    await button.scrollIntoViewIfNeeded()
    await button.click()
  }
  await paper.getByRole('combobox', { name: 'Project' }).click()
  await page.keyboard.type('<b>not html</b> & "quotes" \'single\'')
  // Leave the field (the walk opened a note in another group).
  await clickSidebar(page, 'Notes')
  // Typed and never picked: the field keeps the text, unresolved, and says to pick (KIND-3).
  await expect(paper.getByText('Pick a project from the list for "<b>not html</b> & "quotes" \'single\'".')).toBeVisible()
  expect(await lint(page)).toBe('')
  // The typed text can never be saved, so closing the paper would ask "Close without saving?" (A5) and the next test's reset could not close it.
  await paper.getByRole('combobox', { name: 'Project' }).fill('')
})

/** Three groups: the last-opened section gets about a third of the 784 px workspace. */
async function openThreeGroups(page: Page, last: string) {
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  await clickSidebar(page, 'People')
  await clickSidebar(page, last)
}

test('walk seed 2: the find bar in a narrow panel shrinks instead of widening the panel', async () => {
  const { page } = app
  await openThreeGroups(page, 'Transcripts')
  await openRow(page, 'Garden kickoff call')
  const panel = page.getByRole('region', { name: 'Garden kickoff call' })
  await panel.click({ position: { x: 20, y: 300 } })
  await page.keyboard.press('ControlOrMeta+f')
  await expect(page.getByRole('textbox', { name: 'Find in tab' })).toBeVisible()
  expect(await lint(page)).toBe('')
  await page.keyboard.press('Escape')
})

test('walk seed 3: the linked-objects count beside More actions stays clear of a note\'s first fields', async () => {
  const { page } = app
  // Seed 3 opened this note in a group about 390 px wide, where its Project and Task fields
  // fill the first row up to the linked-objects count.
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  await clickSidebar(page, 'Notes')
  await openRow(page, 'Venue confirmed for the 3rd')
  await expect(page.getByRole('button', { name: /^Show embedded links/u })).toBeVisible()
  expect(await lint(page)).toBe('')
  // The resolved Task's open arrow, which hangs over the People field, still shows on hover and
  // stays reachable when the pointer moves down from the field to it.
  const panel = page.getByRole('region', { name: 'Venue confirmed for the 3rd' })
  const task = panel.getByRole('combobox', { name: 'Belongs to task' })
  const open = panel.getByRole('button', { name: 'Open belongs to task Book the launch venue' })
  await task.hover()
  await expect(open).toHaveCSS('opacity', '1')
  const box = await open.boundingBox()
  if (!box) throw new Error('open arrow has no box')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
  await expect(open).toHaveCSS('opacity', '1')
})

test('walk seed 9: a new chat about an object keeps its context chips clear of the composer buttons in a narrow group', async () => {
  const { page } = app
  await openThreeGroups(page, 'Routines')
  await openRow(page, 'Weekly review')
  await page.getByRole('region', { name: 'Weekly review' }).getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Chat' }).click()
  await page.getByRole('menuitem', { name: 'New chat' }).click()
  // The composer is named "Message" (its placeholder is not its name).
  await expect(page.getByRole('textbox', { name: 'Message', exact: true }).last()).toBeVisible()
  expect(await lint(page)).toBe('')
})

test('walk seed 1: opening Settings from the sidebar while a panel is expanded shows Settings', async () => {
  const { page } = app
  await resetWorkspace(page)
  // Seed 1 steps 4-6: a list, its More actions, Expand panel.
  await clickSidebar(page, 'Notes')
  await page.locator('.workspace-tab-panel:not([hidden])').last().getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Expand panel' }).click()
  await expect(page.locator('.workspace-tabs.is-panel-expanded')).toHaveCount(1)
  await clickSidebar(page, 'Settings')
  await expect(page.getByRole('region', { name: 'Settings' }).last().getByRole('button', { name: /^Open or create vault/u })).toBeVisible()
})

/** The workspace error boundary text, if one tripped. */
async function boundaryText(page: Page) {
  return (await page.locator('.workspace-error-boundary').allInnerTexts()).join(' | ')
}

test('walk seed 5: typing a name with no letter or digit yet ("<") into a new project keeps the app up', async () => {
  const { page } = app
  await resetWorkspace(page)
  const create = page.getByRole('button', { name: 'Create project from sidebar' })
  await create.scrollIntoViewIfNeeded()
  await create.click()
  const name = page.locator('.workspace-tab-panel:not([hidden])').getByRole('textbox', { name: 'Name' }).last()
  await name.click()
  await page.keyboard.type('<b>')
  await page.waitForTimeout(500)
  expect(await boundaryText(page)).toBe('')
  await expect(page.locator('.app-shell')).toHaveCount(1)
  await page.keyboard.press('Escape')
})
