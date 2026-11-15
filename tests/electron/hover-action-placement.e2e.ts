import type { Locator, Page } from '@playwright/test'
import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'
import { desktopLayoutLintExceptions } from './layoutLintExceptions'
import { clickSidebar, openRow, resetWorkspace } from './ux-audit/surfaces'
import { formatLayoutFindings, lintLayout } from '../support/layoutLint'

// Hover actions are drawn inside their anchor (hover-actions.css: .hover-action-inline and
// .hover-action-overlay-end): a reference field's open arrow, a field's dictation mic, a project
// breadcrumb's open arrow, a person pill's open arrow. They used to hang under the anchor, over
// the next field or row, covering its content and taking its clicks. The layout lint skips a
// hidden (opacity 0) action, so each case hovers the anchor and lints while the action shows,
// with no layout-lint exception for these layers. (The chat linked-object edit button and the
// raw file path copy button share the placement; their component tests check it, since neither
// surface can be reached from the seeded desktop app.)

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

/**
 * Hovers `anchor`, waits for `action` to show, checks it lies inside the anchor's own box, and
 * lints with the pointer still there.
 */
async function lintWhileShown(page: Page, anchor: Locator, action: Locator) {
  await page.mouse.move(1, 1)
  await anchor.hover()
  await expect(action).toHaveCSS('opacity', '1')
  const [anchorBox, actionBox] = await Promise.all([anchor.boundingBox(), action.boundingBox()])
  expect(anchorBox && actionBox).toBeTruthy()
  const inside = actionBox!.x >= anchorBox!.x - 0.5 && actionBox!.y >= anchorBox!.y - 0.5
    && actionBox!.x + actionBox!.width <= anchorBox!.x + anchorBox!.width + 0.5
    && actionBox!.y + actionBox!.height <= anchorBox!.y + anchorBox!.height + 0.5
  expect(inside, `action ${JSON.stringify(actionBox)} outside anchor ${JSON.stringify(anchorBox)}`).toBe(true)
  const findings = await lintLayout(page, { axe: false, ignore: desktopLayoutLintExceptions })
  expect(findings, formatLayoutFindings(findings)).toEqual([])
  return action
}

/** The note in a narrow group (Tasks beside it), where its Task field sits right above People. */
async function openNarrowNote(page: Page) {
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  await clickSidebar(page, 'Notes')
  await openRow(page, 'Venue confirmed for the 3rd')
  return page.getByRole('region', { name: 'Venue confirmed for the 3rd' })
}

test('a reference field\'s open arrow and mic sit inside the field, clear of the People chip below', async () => {
  const { page } = app
  const panel = await openNarrowNote(page)
  const field = panel.locator('.reference-input-control').filter({ has: page.getByRole('combobox', { name: 'Belongs to task' }) })
  await lintWhileShown(page, field, field.getByRole('button', { name: 'Open belongs to task Book the launch venue' }))
  await expect(field.getByRole('button', { name: 'Transcribe note task' })).toBeVisible()
  // The People chip under the field still takes its own clicks.
  await panel.getByRole('button', { name: 'Open person Morgan Sample' }).click({ trial: true, timeout: 2_000 })
})

test('a text field\'s mic sits inside the field', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  await openRow(page, 'Write the release notes')
  const panel = page.getByRole('region', { name: 'Write the release notes' })
  const field = panel.locator('.dictatable-text-control').filter({ has: page.getByRole('textbox', { name: 'Name' }) })
  await lintWhileShown(page, field, field.locator('.field-dictation-anchor'))
})

test('a project breadcrumb\'s open arrow sits inside the field', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  await openRow(page, 'Write the release notes')
  const panel = page.getByRole('region', { name: 'Write the release notes' })
  const segment = panel.locator('.project-breadcrumb-segment').first()
  await lintWhileShown(page, segment, segment.getByRole('button', { name: /^Open project/u }))
})

test('a person pill\'s open arrow sits inside the pill', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  const pill = page.locator('.person-pill-button', { hasText: 'Alex Example' }).first()
  await lintWhileShown(page, pill, pill.locator('.person-pill-open-button'))
})


test('a search field\'s mic sits inside the field', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Guides')
  const search = page.locator('.search-input').filter({ has: page.locator('.field-dictation-anchor') }).first()
  await lintWhileShown(page, search, search.locator('.field-dictation-anchor'))
})

test('a tab close button stays on its tab in every painted frame while the tab slides', async () => {
  const { page } = app
  await resetWorkspace(page)
  // A strip of four tabs (the last group takes what does not fit beside the others): up to
  // three share its width equally (data-fit-tabs).
  const strip = page.locator('.workspace-tab-scroll-host').filter({ has: page.locator('.workspace-tab[data-tab-id]').nth(3) }).first()
  for (const section of ['Tasks', 'Notes', 'Search', 'Transcripts', 'People', 'Calendar']) {
    if (await strip.count() > 0) break
    await clickSidebar(page, section)
  }
  await expect(strip).toHaveCount(1)
  // The tab slides the way useFlipLayout slides it (motionHooks.ts: an inverted transform, then
  // the motion-flip-active transition back to none). The gap between each shown close button's
  // trailing edge and its tab's is read in a ResizeObserver callback, which runs after every
  // animation frame callback and layout, just before paint: what the user sees in that frame.
  const sample = await strip.evaluate((host) => new Promise<{ maxGap: number; slidingFrames: number; frames: number; shown: string }>((resolve) => {
    const shown = Array.from(host.querySelectorAll<HTMLElement>('[data-close-tab-id]')).find((button) => getComputedStyle(button).visibility !== 'hidden')
    const tab = host.querySelector<HTMLElement>(`.workspace-tab[data-tab-id="${shown?.dataset.closeTabId}"]`)!
    const sample = { maxGap: 0, slidingFrames: 0, frames: 0, shown: String(shown?.dataset.closeTabId) }
    const probe = document.body.appendChild(document.createElement('div'))
    probe.style.cssText = 'position:fixed;left:0;top:0;height:1px;width:1px;pointer-events:none'
    const end = performance.now() + 500
    const observer = new ResizeObserver(() => {
      sample.frames += 1
      if (tab.classList.contains('motion-flip-active') && getComputedStyle(tab).transform !== 'none') sample.slidingFrames += 1
      for (const button of Array.from(host.querySelectorAll<HTMLElement>('[data-close-tab-id]'))) {
        if (getComputedStyle(button).visibility === 'hidden') continue
        const owner = host.querySelector<HTMLElement>(`.workspace-tab[data-tab-id="${button.dataset.closeTabId}"]`)
        if (owner) sample.maxGap = Math.max(sample.maxGap, Math.abs(button.getBoundingClientRect().right - owner.getBoundingClientRect().right))
      }
    })
    observer.observe(probe)
    const frame = () => {
      if (performance.now() > end) {
        observer.disconnect()
        probe.remove()
        resolve(sample)
        return
      }
      probe.style.width = `${1 + (sample.frames % 2)}px`
      requestAnimationFrame(frame)
    }
    tab.style.transformOrigin = 'top left'
    tab.style.transform = 'translate(-60px, 0px)'
    tab.getBoundingClientRect()
    tab.classList.add('motion-flip-active')
    tab.style.transform = ''
    window.setTimeout(() => tab.classList.remove('motion-flip-active'), 260)
    requestAnimationFrame(frame)
  }))
  expect(sample.slidingFrames, `frames ${sample.frames}, sliding tab ${sample.shown}`).toBeGreaterThan(3)
  expect(sample.maxGap, `widest gap over ${sample.frames} frames ${sample.shown}`).toBeLessThanOrEqual(1)
})
