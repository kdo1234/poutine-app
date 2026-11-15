import { expect, test, type Page } from '@playwright/test'
import { collectHeaderActionOverlaps, scrollPanelBodies } from '../support/headerActionOverlap'
import { installMobileNativeHarness, openMobileApp, waitForMotionToSettle } from './mobileHarness'

// UXIPAD: targeted regressions found by the iPad Air 13-inch (M4) usability pass.
// The broad layout checks live in mobile-layout-lint.mobile.spec.ts (iPad viewports).

const portrait = { width: 1032, height: 1376 }
const landscape = { width: 1376, height: 1032 }

test.use({ viewport: portrait, hasTouch: true })

const tableNote = [
  '+++', 'format = "poutine.note.v1"', 'id = "note_ipad_table"', 'createdAt = 2026-09-06T09:00:00.000Z',
  'updatedAt = 2026-09-06T09:00:00.000Z', 'pinned = false', 'archived = false', 'sequence = 0', 'people = []',
  'sourceQuoteText = ""', '+++', '# Budget table', '', 'Costs so far.', '', '| Item | Cost | Owner | Due |', '| --- | --- | --- | --- |',
  '| Venue | 1200 | Alex | Friday |', '| Catering | 800 | Riley | Monday |', '',
].join('\n')

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'iPad findings')
  await installMobileNativeHarness(page, { deviceKind: 'ipad', seedDemoVault: true, files: { 'note/note_ipad_table.md': tableNote } })
  await openMobileApp(page)
})

async function tapSidebar(page: Page, label: string) {
  await page.locator('.sidebar nav button').filter({ hasText: new RegExp(`^${label}`) }).filter({ visible: true }).first().tap()
  await waitForMotionToSettle(page)
}

const openTabCount = (page: Page) => page.getByRole('tab').count()
const visibleGroupWidths = (page: Page) => page.locator('.workspace-tab-group').evaluateAll((groups) => groups.map((group) => Math.round(group.getBoundingClientRect().width)))

// The Close Tabs menu's rows sat under its own full-screen backdrop (z 45 over a z-auto
// popover), so tapping "Close All Tabs" only dismissed the menu and closed nothing.
test('Close Tabs → Close All Tabs closes every tab', async ({ page }) => {
  await tapSidebar(page, 'Tasks')
  await tapSidebar(page, 'Notes')
  expect(await openTabCount(page)).toBeGreaterThanOrEqual(2)
  await tapSidebar(page, 'Close Tabs')
  await page.getByRole('menuitem', { name: 'Close All Tabs' }).tap({ timeout: 5000 })
  await expect.poll(() => openTabCount(page)).toBe(0)
})

// Every sidebar destination opened in a new side-by-side column: four taps gave four
// 190-250 pt columns in portrait, with titles broken letter by letter and fields cut off.
for (const [name, viewport, maxColumns] of [['portrait', portrait, 2], ['landscape', landscape, 3]] as const) {
  test(`${name}: sidebar destinations open side by side only while each column stays at least 360 pt wide`, async ({ page }) => {
    await page.setViewportSize(viewport)
    for (const label of ['Tasks', 'Notes', 'People', 'Settings', 'Calendar']) await tapSidebar(page, label)
    const widths = await visibleGroupWidths(page)
    expect(widths.length, `columns: ${widths.join(', ')}`).toBeLessThanOrEqual(maxColumns)
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(360)
    // Every destination is still open, as a tab.
    expect(await openTabCount(page)).toBeGreaterThanOrEqual(5)
  })
}

// Rotating to portrait (or narrowing the window in Split View) folds the extra columns into
// the rightmost one instead of squeezing every column.
test('rotating from landscape to portrait folds a third column into the last one', async ({ page }) => {
  await page.setViewportSize(landscape)
  for (const label of ['Tasks', 'Notes', 'People']) await tapSidebar(page, label)
  expect((await visibleGroupWidths(page)).length).toBe(3)
  await page.setViewportSize(portrait)
  await expect.poll(async () => (await visibleGroupWidths(page)).length).toBe(2)
  expect(Math.min(...await visibleGroupWidths(page))).toBeGreaterThanOrEqual(360)
  expect(await openTabCount(page)).toBe(4)
})

async function openTasks(page: Page) {
  await tapSidebar(page, 'Tasks')
  const list = page.locator('.workspace-tab-panel[data-panel-id="list:tasks"]')
  await list.locator('.dock-row').first().waitFor()
  return list
}

// On touch there is no hover, so the hover-only "open" arrows are always drawn: every person
// pill in a list row had a tab hanging under it (over the next line), the pill was its own
// 21 pt button nested in the row's button, and the Project field's arrow hung over Name.
test('a list row is one tap target: no person-pill buttons or hanging arrows inside it', async ({ page }) => {
  const list = await openTasks(page)
  const row = list.locator('.dock-row').filter({ hasText: 'Write the release notes' })
  expect(await row.locator('button, [role="button"]').count(), 'controls nested in the row').toBe(0)
  await expect(row.locator('.person-pill-open-button')).toHaveCount(0)
  await row.getByText('Alex Example').tap()
  await expect(page.locator('.workspace-tab-panel[data-panel-id^="task:"]')).toHaveCount(1)
})

test("a task's Project field keeps its open button inside the field", async ({ page }) => {
  const list = await openTasks(page)
  await list.locator('.dock-row').filter({ hasText: 'Write the release notes' }).tap()
  const panel = page.locator('.workspace-tab-panel[data-panel-id^="task:"]')
  const control = panel.locator('.project-breadcrumb-control')
  const open = control.getByRole('button', { name: 'Open project Product launch' })
  await expect(open).toBeVisible()
  const [field, button] = [await control.boundingBox(), await open.boundingBox()]
  expect(button!.y, 'open button top').toBeGreaterThanOrEqual(field!.y - 1)
  expect(button!.y + button!.height, 'open button bottom').toBeLessThanOrEqual(field!.y + field!.height + 1)
})

async function tapExactSidebar(page: Page, label: string) {
  const button = page.locator('.sidebar nav').getByRole('button', { name: new RegExp(`^${label}( \\(\\d+\\)| \\d+ sync conflicts? need attention)?$`, 'u') }).first()
  await button.scrollIntoViewIfNeeded()
  await button.tap()
  await waitForMotionToSettle(page)
}

async function closeAllTabs(page: Page) {
  if (await page.getByRole('tab').count() === 0) return
  await tapExactSidebar(page, 'Close Tabs')
  await page.getByRole('menuitem', { name: 'Close All Tabs' }).tap({ timeout: 5_000 })
  await expect.poll(() => page.getByRole('tab').count()).toBe(0)
}

const ipadHeaderScreens = [
  'Chats', 'People', 'Projects', 'Tasks', 'Notes', 'Transcripts', 'Papers', 'Sources', 'Routines',
  'Teams', 'Calendar', 'Search', 'Settings', 'Learn', 'Models',
  'Sync', 'Guides', 'History', 'Tabs',
]

// Header actions sit in their own row. Scrolled body content, including a sticky toolbar,
// must not pass under them. The old floating ••• covered Calendar, Settings, and Tabs.
test('scrolled screens stay clear of header actions', async ({ page }) => {
  test.setTimeout(180_000)
  const failures: string[] = []
  for (const label of ipadHeaderScreens) {
    await closeAllTabs(page)
    // The Tabs overview button is disabled with no open tab.
    if (label === 'Tabs') await tapExactSidebar(page, 'Tasks')
    await tapExactSidebar(page, label)
    await page.evaluate(scrollPanelBodies)
    const hits = await page.evaluate(collectHeaderActionOverlaps)
    if (hits.length) failures.push(`${label}: ${hits.join(' | ')}`)
  }
  await closeAllTabs(page)
  await tapExactSidebar(page, 'Tasks')
  await page.locator('.dock-row').filter({ hasText: 'Write the release notes' }).tap()
  await waitForMotionToSettle(page)
  const taskHitsAtTop = await page.evaluate(collectHeaderActionOverlaps)
  await page.evaluate(scrollPanelBodies)
  const taskHits = [...taskHitsAtTop, ...await page.evaluate(collectHeaderActionOverlaps)]
  if (taskHits.length) failures.push(`task: ${taskHits.join(' | ')}`)
  await closeAllTabs(page)
  await tapExactSidebar(page, 'Notes')
  await page.locator('.dock-row').filter({ hasText: 'Launch checklist' }).tap()
  await waitForMotionToSettle(page)
  const noteHitsAtTop = await page.evaluate(collectHeaderActionOverlaps)
  await page.evaluate(scrollPanelBodies)
  const noteHits = [...noteHitsAtTop, ...await page.evaluate(collectHeaderActionOverlaps)]
  if (noteHits.length) failures.push(`note: ${noteHits.join(' | ')}`)
  await closeAllTabs(page)
  for (const label of ['Tasks', 'Notes', 'Calendar']) await tapExactSidebar(page, label)
  await page.evaluate(scrollPanelBodies)
  const splitHits = await page.evaluate(collectHeaderActionOverlaps)
  if (splitHits.length) failures.push(`split: ${splitHits.join(' | ')}`)
  expect(failures).toEqual([])
})

/** Controls whose touch area (the control plus an absolutely positioned ::after hit-slop, or its field wrapper) is under 44 pt. */
async function smallTargets(page: Page, scope: string) {
  return page.locator(scope).first().evaluate((root) => [...root.querySelectorAll<HTMLElement>('button, input:not([type="hidden"]), select, [role="button"]')]
    .filter((element) => element.getBoundingClientRect().width >= 1 && getComputedStyle(element).visibility !== 'hidden' && !element.closest('[aria-hidden="true"]'))
    .map((element) => {
      const host = element.matches('input, select') ? element.closest('label, .field-control') ?? element : element
      const rect = host.getBoundingClientRect()
      const after = getComputedStyle(element, '::after')
      const slop = after.position === 'absolute' && after.content !== 'none' ? -parseFloat(after.top) || 0 : 0
      return { name: element.getAttribute('aria-label') ?? (element.textContent ?? '').trim().slice(0, 24), width: rect.width + 2 * slop, height: rect.height + 2 * slop }
    })
    .filter((target) => target.width < 43.5 || target.height < 43.5)
    .map((target) => `${target.name} ${Math.round(target.width)}×${Math.round(target.height)}`))
}

// The iPad default density used 38–40 pt controls (32 pt inline buttons): sidebar rows, the
// + buttons, tab close buttons, list toolbars, form fields and menu rows were all under the
// 44 pt touch target (Apple HIG), unlike the iPhone.
test('sidebar, tab strip and a task form take taps across 44 pt', async ({ page }) => {
  expect(await smallTargets(page, '.sidebar nav')).toEqual([])
  const list = await openTasks(page)
  expect(await smallTargets(page, '.workspace-tab-list')).toEqual([])
  expect(await smallTargets(page, '.workspace-tab-panel[data-panel-id="list:tasks"] .dock-list-controls')).toEqual([])
  await list.locator('.dock-row').filter({ hasText: 'Write the release notes' }).tap()
  expect(await smallTargets(page, '.workspace-tab-panel[data-panel-id^="task:"] .panel-body')).toEqual([])
})

// Centered popups (the command palette) kept a 12 pt margin from the screen edge but grew to
// the full height minus 24 pt: with the status bar (24 pt) and home indicator (20 pt) the
// palette's search field sat under the clock and its last rows under the home indicator.
test('the command palette stays between the status bar and the home indicator', async ({ page }) => {
  await page.addStyleTag({ content: '.app-shell[data-device-class] { --mobile-safe-area-top: 24px !important; --mobile-safe-area-bottom: 20px !important; }' })
  await page.locator('.sidebar nav button[aria-label="Open command palette"]').first().tap()
  const frame = page.locator('.popup-frame.command-palette')
  await frame.waitFor()
  await waitForMotionToSettle(page)
  const box = (await frame.boundingBox())!
  const viewportHeight = page.viewportSize()!.height
  expect(box.y, 'palette top').toBeGreaterThanOrEqual(24)
  expect(box.y + box.height, 'palette bottom').toBeLessThanOrEqual(viewportHeight - 20)
})

// Review's 'All' filter (Review opens from Learn, not the sidebar) was a 41 pt wide text button.
test('short text buttons are 44 pt wide (Learn → Review → All)', async ({ page }) => {
  await tapSidebar(page, 'Learn')
  await page.getByRole('tab', { name: /^Review/ }).filter({ visible: true }).first().tap()
  const all = page.getByRole('button', { name: 'All', exact: true }).first()
  await all.waitFor()
  expect((await all.boundingBox())!.width).toBeGreaterThanOrEqual(44)
})

// Note tables broke words letter by letter in a narrow column ('Ow/ner', 'Frid/ay',
// 'Caterin/g'): the cells inherited overflow-wrap: anywhere, so a column shrank below its
// words. The table scrolls sideways in its own wrapper instead.
test("a note table's cells keep their words whole", async ({ page }) => {
  const notes = page.locator('.workspace-tab-panel[data-panel-id="list:notes"]')
  await tapSidebar(page, 'Notes') // beside Welcome: the note gets half the width
  await notes.getByText('Budget table', { exact: true }).first().tap()
  const cells = page.locator('.markdown-body-editor[data-chrome="notes"] table td, .markdown-body-editor[data-chrome="notes"] table th').filter({ visible: true })
  await cells.first().waitFor()
  const split = await cells.evaluateAll((elements) => elements.flatMap((cell) => {
    const text = (cell.textContent ?? '').trim()
    if (!text || /\s/.test(text)) return []
    const lines = new Set<number>()
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const rect of range.getClientRects()) if (rect.width > 0) lines.add(Math.round(rect.top))
    }
    return lines.size > 1 ? [text] : []
  }))
  expect(split).toEqual([])
})

// In a narrow Split View / Stage Manager window the sidebar kept its 260 pt beside the
// content: at 375 pt the panel was about 115 pt wide. In a compact window the sidebar is
// hidden, opens over the content from its button, and closes after a destination is chosen.
test('a narrow window hides the sidebar, opens it over the content, and closes it after a choice', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 1366 })
  const panelWidth = () => page.locator('.workspace-tab-group').first().evaluate((group) => group.getBoundingClientRect().width)
  await expect.poll(panelWidth, { message: 'panel width with the sidebar hidden' }).toBeGreaterThanOrEqual(360)
  await page.getByRole('button', { name: 'Show left sidebar' }).tap()
  await waitForMotionToSettle(page)
  expect(await panelWidth(), 'the sidebar opens over the content, not beside it').toBeGreaterThanOrEqual(360)
  await page.locator('.sidebar nav button').filter({ hasText: /^Tasks/ }).first().tap()
  await expect(page.getByRole('button', { name: 'Show left sidebar' })).toBeVisible()
  await expect(page.locator('.workspace-tab-panel[data-panel-id="list:tasks"]')).toBeVisible()
  // Back to full screen: the sidebar is shown again.
  await page.setViewportSize(portrait)
  await expect(page.getByRole('button', { name: 'Hide left sidebar' })).toBeVisible()
})
