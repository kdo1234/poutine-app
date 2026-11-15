import { expect, test, type Page } from '@playwright/test'
import { createMobileObject, installMobileNativeHarness, openMobileApp, openMobileUtility, waitForMotionToSettle } from './mobileHarness'
import { installedLearnPackFile } from '../support/learnPackFixture'
import { at } from '../../src/test/at';

// UXIPHONE: targeted regressions found by the iPhone 16 usability pass.
// The broad layout checks live in mobile-layout-lint.mobile.spec.ts.

const iphone16 = { width: 393, height: 852 }

test.use({ viewport: iphone16 })

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone 16 findings')
  // The bundled Learn pack is installed, so Learn opens on its path view rather than the library.
  const learnpack = installedLearnPackFile()
  await installMobileNativeHarness(page, { deviceKind: 'iphone', seedDemoVault: true, files: { [learnpack.path]: learnpack.text } })
  await openMobileApp(page)
})

/** Visible text elements in a panel's scroller whose box runs past the scroller's right edge. */
async function textPastTheEdge(page: Page, panelId: string) {
  return page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"] .screen-scroll`).evaluate((scroller) => {
    const edge = scroller.getBoundingClientRect().right
    return [...scroller.querySelectorAll<HTMLElement>('p, h2, h3, small, strong, span, label')]
      .filter((element) => element.getClientRects().length > 0 && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim()))
      .filter((element) => element.getBoundingClientRect().right > edge + 1)
      .map((element) => `${element.tagName.toLowerCase()}: ${(element.textContent ?? '').trim().slice(0, 40)}`)
      .slice(0, 5)
  })
}

test('Guides text wraps inside the screen instead of running off the right edge', async ({ page }) => {
  const panelId = await openMobileUtility(page, 'Guides')
  expect(await textPastTheEdge(page, panelId)).toEqual([])
})

async function openTasks(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
  await page.locator('.phone-slide-menu button[aria-label="Tasks"]').tap()
  const list = page.locator('.workspace-tab-panel[data-panel-id="list:tasks"]')
  await list.locator('.dock-row').first().waitFor()
  return list
}

// A person pill inside a list row was its own 23 pt button nested in the row's button
// (invalid HTML, React warned), with an always-visible "open" arrow hanging under it and
// over the next pill. On a phone, tapping the name opened the person instead of the task.
test('a list row is one tap target: tapping the person name in a task row opens the task', async ({ page }) => {
  const list = await openTasks(page)
  const row = list.locator('.dock-row').filter({ hasText: 'Write the release notes' })
  expect(await row.locator('button, [role="button"]').count(), 'controls nested in the row').toBe(0)
  await expect(row.locator('.person-pill-open-button')).toHaveCount(0)
  await row.getByText('Alex Example').tap()
  await expect(page.locator('.workspace-tab-panel[data-panel-id^="task:"]')).toHaveCount(1)
})

// The reference "open" arrow (hover-only on Mac, always shown on touch) hung under the
// project field and over the Name field below it.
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

/** The element on top at the centre of the quick-capture button, or 'hidden'. */
async function onTopOfCaptureButton(page: Page) {
  return page.evaluate(() => {
    const fab = document.querySelector('.quick-capture-launcher')
    if (!fab || fab.getClientRects().length === 0) return 'hidden'
    const rect = fab.getBoundingClientRect()
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return top?.closest('.quick-capture-launcher') ? 'capture button' : 'covered'
  })
}

// The quick-capture button (z 40, fixed) was drawn over the ••• menu, the project picker
// sheet, list popovers and the chat composer, hiding their bottom rows.
test('the quick-capture button steps aside for menus, sheets and the chat composer', async ({ page }) => {
  const list = await openTasks(page)
  expect(await onTopOfCaptureButton(page), 'on a list').toBe('capture button')
  await list.locator('button[aria-label*="ilter" i]').first().tap()
  await expect(page.getByRole('dialog').first()).toBeVisible()
  expect(await onTopOfCaptureButton(page), 'filter popover open').toBe('hidden')
  await page.keyboard.press('Escape')
  await list.locator('.dock-row').filter({ hasText: 'Write the release notes' }).tap()
  await page.locator('.workspace-tab-panel[data-panel-id^="task:"] .phone-action-overflow').waitFor({ state: 'attached' })
  await waitForMotionToSettle(page)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: '__overflow' } })))
  await expect(page.getByRole('menu')).toBeVisible()
  expect(await onTopOfCaptureButton(page), '••• menu open').toBe('hidden')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: '__overflow' } })))
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect.poll(() => onTopOfCaptureButton(page), { message: 'menu closed again' }).toBe('capture button')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu button[aria-label="New chat"]').tap()
  await page.locator('.workspace-tab-panel form.composer').waitFor()
  expect(await onTopOfCaptureButton(page), 'chat composer on screen').toBe('hidden')
})

// The chat composer's paperclip is the iOS add sheet: Photo Library, Take Photo, File, From Vault.
test('the chat paperclip opens the add sheet with the vault row, and a refused file stays as a red chip', async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu button[aria-label="New chat"]').tap()
  await page.locator('.workspace-tab-panel form.composer').waitFor()
  await page.getByRole('button', { name: 'Attach file' }).tap()
  const sheet = page.getByRole('dialog', { name: 'Attach' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('button')).toContainText(['Photo Library', 'Take Photo', 'File', 'From Vault…'])
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  // A file intake refuses (an old Office format) shows as a red chip and is never attached.
  await page.locator('input[type="file"]').last().setInputFiles({ name: 'Budget.doc', mimeType: 'application/msword', buffer: Buffer.from('old') })
  await expect(page.locator('.attachment-chip-rejected')).toContainText('old Office format')
})

// Scrolled to the end, the last content of a long panel ended under the quick-capture button.
test('the end of a long panel scrolls clear of the quick-capture button', async ({ page }) => {
  await page.addStyleTag({ content: '.app-shell[data-device-class] { --mobile-safe-area-bottom: 34px !important; }' })
  // Search: a list panel (flex column scroller) — its list used to shrink to the screen and
  // spill its last rows past the end padding, flush with the bottom edge.
  for (const utility of ['Guides', 'Learn', 'Settings', 'Search']) {
    const panelId = await openMobileUtility(page, utility)
    const overlap = await page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"] .screen-scroll`).evaluate((scroller) => {
      scroller.scrollTop = scroller.scrollHeight
      const fab = document.querySelector('.quick-capture-launcher')!.getBoundingClientRect()
      const content = [...scroller.querySelectorAll<HTMLElement>('p, li, button, h2, h3, small, input')].filter((element) => element.getClientRects().length > 0)
      const lastBottom = Math.max(...content.map((element) => element.getBoundingClientRect().bottom))
      // A button that stepped aside (for a menu, sheet or the error tray) has nothing to clear.
      return fab.height === 0 ? 0 : Math.round(lastBottom - fab.top)
    })
    expect(overlap, `${utility}: last content bottom minus capture button top`).toBeLessThanOrEqual(0)
  }
})

// The note's bottom toolbar (z 1300, portaled) was drawn over the open slide-out menu
// (z 201) and its backdrop, covering the menu's footer.
test("the slide-out menu covers the note's bottom toolbar", async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  // The menu slides in: Playwright's stability check can pass before the slide starts (the failed run
  // tapped at x=15, on the menu's still-moving left edge, and hit the Notes label instead of New note).
  await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
  await waitForMotionToSettle(page)
  await page.locator('.phone-slide-menu button[aria-label="New note"]').tap()
  const toolbar = page.locator('.note-bottom-toolbar')
  await expect(toolbar).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
  await waitForMotionToSettle(page)
  const onTop = await toolbar.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return [rect.left + 12, rect.left + rect.width / 2, rect.right - 12].map((x) => {
      const top = document.elementFromPoint(x, rect.top + rect.height / 2)
      return top?.closest('.note-bottom-toolbar') ? 'toolbar' : 'menu'
    })
  })
  expect(onTop).toEqual(['menu', 'menu', 'menu'])
})

test.describe('largest text size', () => {
  test.beforeEach(async ({ page }) => {
    // Re-open with Settings → Text Size +50 % (the harness reads settings/app-settings.json).
    await installMobileNativeHarness(page, { deviceKind: 'iphone', seedDemoVault: true, files: { 'settings/app-settings.json': JSON.stringify({ fontScalePercent: 50 }) } })
    await page.reload()
    await openMobileApp(page)
  })

  // At the largest text size the Learn view switch (Path/Map/Browse/Glossary) did not wrap, so
  // Glossary ran off the right edge; History's "Showing latest N commits" (right-aligned,
  // nowrap) was pushed off the left edge.
  test('Learn and History toolbars wrap instead of running off the screen', async ({ page }) => {
    for (const utility of ['Learn', 'History']) {
      const panelId = await openMobileUtility(page, utility)
      const off = await page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"] .screen-scroll`).evaluate((scroller) => {
        const box = scroller.getBoundingClientRect()
        return [...scroller.querySelectorAll<HTMLElement>('button, .git-history-summary')]
          .filter((element) => element.getClientRects().length > 0)
          .filter((element) => { const rect = element.getBoundingClientRect(); return rect.right > box.right + 1 || rect.left < box.left - 1 })
          .map((element) => (element.textContent ?? '').trim().slice(0, 30))
      })
      expect(off, utility).toEqual([])
    }
  })

  // The magnifier is 1em (it grows with the text) in a fixed 16 px grid column, so at a large
  // text size it was drawn over the start of the placeholder ("QSearch").
  test("a list's search field keeps its icon clear of the text", async ({ page }) => {
    const list = await openTasks(page)
    const gap = await list.locator('.search-input').first().evaluate((field) => {
      const icon = field.querySelector('svg')!.getBoundingClientRect()
      const input = field.querySelector('input')!
      const style = getComputedStyle(input)
      return Math.round(input.getBoundingClientRect().left + parseFloat(style.paddingLeft) - icon.right)
    })
    expect(gap, 'space between the icon and the text').toBeGreaterThanOrEqual(0)
  })
})

// Form fields size to their content (min-width: max-content) so a long placeholder or value
// pushed the field past the screen edge: a new task's Recurrence field ("daily, weekly:mon,
// thu, monthly:15") and a schedule's device chip ("This device (…)") were cut off.
test('object form fields stay within the screen', async ({ page }) => {
  for (const [menuLabel, sidebarLabel] of [['New task', 'Create task from sidebar'], ['New routine', 'Create routine from sidebar']] as const) {
    const panelId = await createMobileObject(page, menuLabel, sidebarLabel)
    const past = await page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"] .screen-scroll`).evaluate((scroller) => {
      const edge = scroller.getBoundingClientRect().right
      return [...scroller.querySelectorAll<HTMLElement>('.form-field-grid > *')]
        .filter((field) => field.getClientRects().length > 0 && field.getBoundingClientRect().right > edge + 1)
        .map((field) => `${field.textContent?.trim().slice(0, 30) || field.querySelector('input')?.getAttribute('placeholder')}: ${Math.round(field.getBoundingClientRect().right)} > ${Math.round(edge)}`)
    })
    expect(past, menuLabel).toEqual([])
  }
})

// Learn's activity heatmap draws 11 pt day squares; 371 of them as buttons were each under the
// 44 pt touch target. The grid is one control instead: a tap anywhere on it, even between
// squares, picks the nearest day, and the line under the grid says what was done that day.
test('tapping the Learn activity heatmap between squares picks the nearest day', async ({ page }) => {
  const panelId = await openMobileUtility(page, 'Learn')
  const panel = page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
  const grid = panel.getByRole('grid', { name: 'Activity over the last year' })
  await expect(grid).toBeVisible()
  expect(await grid.locator('button').count()).toBe(0)
  // A day a week ago (the grid starts scrolled to this week), tapped in the gap 1 pt right of and
  // below its square (still nearer to it than to the next square in either direction).
  const days = grid.locator('[role="gridcell"]:not([data-future])')
  const day = days.nth((await days.count()) - 8)
  const label = (await day.getAttribute('aria-label')) ?? ''
  const box = (await day.boundingBox())!
  const gridBox = (await grid.boundingBox())!
  await grid.tap({ position: { x: box.x + box.width + 1 - gridBox.x, y: box.y + box.height + 1 - gridBox.y } })
  await expect(panel.locator('.learn-activity-detail strong')).toHaveText(at(label.split(':'), 0))
  await expect(day).toHaveAttribute('aria-selected', 'true')
})

// Inline icon buttons (clear date ×, change project, remove person ×, tab overview close …)
// are 36 pt on iPhone by the density tokens; their touch area must still be 44 pt.
test('inline icon buttons take taps across a 44 pt area', async ({ page }) => {
  const list = await openTasks(page)
  await list.locator('.dock-row').filter({ hasText: 'Write the release notes' }).tap()
  const panel = page.locator('.workspace-tab-panel[data-panel-id^="task:"]')
  for (const name of ['Clear date', 'Change project', 'Remove Alex Example']) {
    const button = panel.getByRole('button', { name }).first()
    await expect(button).toBeVisible()
    const misses = await button.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      // Points 20 pt from the centre (well outside the 34–36 pt button, inside its 44 pt
      // touch area) must hit the button.
      const points: Array<[number, number]> = [[cx - 20, cy], [cx + 20, cy], [cx, cy - 20], [cx, cy + 20]]
      return points
        .filter(([x, y]) => !element.contains(document.elementFromPoint(x, y)))
        .map(([x, y]) => `${Math.round(x - cx)},${Math.round(y - cy)}`)
    })
    expect(misses, `${name}: offsets that miss`).toEqual([])
  }
})

// The Calendar kind filters look like toggle chips, but only their 22 pt checkbox toggled:
// tapping the word ("Transcripts") did nothing.
test('a Calendar filter chip toggles when its name is tapped', async ({ page }) => {
  const panelId = await openMobileUtility(page, 'Calendar')
  const panel = page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
  const checkbox = panel.getByRole('checkbox', { name: 'Transcripts' })
  await expect(checkbox).toBeChecked()
  await panel.locator('.calendar-kind-filter').filter({ hasText: 'Transcripts' }).getByText('Transcripts').tap()
  await expect(checkbox).not.toBeChecked()
})

// A transcript's task suggestion drew its Urgent flag outside the 22 pt checkbox's hit area
// (a span, not the shared CheckboxInput label), so tapping the flag did nothing.
test("tapping a task suggestion's Urgent flag toggles it", async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu button[aria-label="Transcripts"]').tap()
  await page.locator('.workspace-tab-panel[data-panel-id="list:transcripts"] .dock-row').first().tap()
  const panel = page.locator('.workspace-tab-panel[data-panel-id^="transcript:"]')
  const urgent = panel.getByRole('checkbox', { name: 'Task suggestion 1 urgent' })
  await expect(urgent).toBeVisible()
  const before = await urgent.isChecked()
  await panel.locator('.object-suggestion-urgent-field .icon-checkbox-icon').first().tap()
  await expect(urgent).toBeChecked({ checked: !before })
})

test.describe('largest text size — quick capture', () => {
  test.beforeEach(async ({ page }) => {
    await installMobileNativeHarness(page, { deviceKind: 'iphone', seedDemoVault: true, files: { 'settings/app-settings.json': JSON.stringify({ fontScalePercent: 50 }) } })
    await page.reload()
    await openMobileApp(page)
  })

  // When the sheet's content was taller than the sheet, its grid rows shrank to their
  // min-height (44 pt), so the 4-line capture field overflowed its frame and the Save as
  // picker was drawn over its text. Rows keep their content height; the body scrolls.
  test('the quick-capture field keeps its full height, clear of the Save as picker', async ({ page }) => {
    await page.getByRole('button', { name: 'Quick capture' }).tap()
    const sheet = page.getByRole('dialog', { name: 'Quick capture' })
    const field = sheet.getByRole('textbox', { name: 'Capture' })
    await expect(field).toBeVisible()
    const [frame, text, select] = await Promise.all([
      sheet.locator('.multiline-textarea-control').boundingBox(),
      field.boundingBox(),
      sheet.getByRole('combobox', { name: 'Save as' }).boundingBox(),
    ])
    expect(frame!.y + frame!.height, 'field frame contains the text area').toBeGreaterThanOrEqual(text!.y + text!.height - 1)
    expect(select!.y, 'Save as starts below the field').toBeGreaterThanOrEqual(frame!.y + frame!.height - 1)
  })
})

// The Routines list showed two identical "+" buttons, one under the other: New schedule and
// New daily briefing. The briefing button now says what it creates.
test('the Routines list labels its daily-briefing button', async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu button[aria-label="Routines"]').tap()
  const list = page.locator('.workspace-tab-panel[data-panel-id="list:routines"]')
  const briefing = list.getByRole('button', { name: 'New daily briefing' })
  await expect(briefing).toBeVisible()
  await expect(briefing).toHaveText('New daily briefing')
})

// A person chip in a reference field (a task's assignees) was a 36 pt tall target inside
// its 44 pt field; it now takes taps across the field's height.
test("a task's assignee chip takes taps across 44 pt", async ({ page }) => {
  const list = await openTasks(page)
  await list.locator('.dock-row').filter({ hasText: 'Write the release notes' }).tap()
  const chip = page.locator('.workspace-tab-panel[data-panel-id^="task:"]').getByRole('button', { name: 'Open person Alex Example' })
  await expect(chip).toBeVisible()
  const misses = await chip.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    return [cy - 21, cy + 21].filter((y) => !element.contains(document.elementFromPoint(cx, y))).map((y) => Math.round(y - cy))
  })
  expect(misses).toEqual([])
})

// A transcript's collapsed preview cut its last visible line in half with no sign that more
// text follows; the cut-off line now fades out.
test("a transcript's collapsed preview fades out where it is cut off", async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu button[aria-label="Transcripts"]').tap()
  await page.locator('.workspace-tab-panel[data-panel-id="list:transcripts"] .dock-row').first().tap()
  const text = page.locator('.workspace-tab-panel[data-panel-id^="transcript:"] .transcript-readable-text')
  await expect(text).toBeVisible()
  await expect(text).toHaveAttribute('data-clipped', 'true')
  expect(await text.evaluate((element) => getComputedStyle(element).webkitMaskImage || getComputedStyle(element).maskImage)).toContain('gradient')
})

// Opening a note's ••• menu while typing left the keyboard up (hiding the menu's lower half)
// and the formatting pill drawn over the menu. The menu now closes the keyboard, and no
// note chrome covers any of its rows.
test("a note's ••• menu closes the keyboard and nothing covers its rows", async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu button[aria-label="Notes"]').tap()
  await page.locator('.workspace-tab-panel[data-panel-id="list:notes"]').getByText('Launch checklist', { exact: true }).tap()
  const content = page.locator('.markdown-body-editor[data-chrome="notes"] .markdown-body-content[contenteditable]').filter({ visible: true })
  await content.waitFor()
  await content.evaluate((element) => (element as HTMLElement).focus())
  await expect(page.locator('.note-keyboard-toolbar')).toHaveCount(1)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: '__overflow' } })))
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.isContentEditable ?? false), 'editor still focused').toBe(false)
  await waitForMotionToSettle(page)
  const covered = await menu.evaluate((element) => [...element.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .filter((item) => {
      const rect = item.getBoundingClientRect()
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return !element.contains(top)
    })
    .map((item) => item.getAttribute('aria-label') ?? item.textContent))
  expect(covered, 'menu rows covered by something else').toEqual([])
  // With the keyboard gone the not-typing bottom toolbar must not sit on the menu either.
  await expect(page.locator('.note-bottom-toolbar')).toBeHidden()
})

// The Close Tabs menu stayed on screen after the native menu button was tapped again (the
// native bar sends no web pointer event), floating over whatever opened next.
test('the native menu button dismisses an open Close Tabs menu', async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu button[aria-label="Close tabs"]').tap()
  const closeAll = page.getByText('Close All Tabs', { exact: true })
  await expect(closeAll).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await expect(closeAll).toHaveCount(0)
})
