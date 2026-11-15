import type { Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp, openMobileUtility } from './mobileHarness'

// Regression for the iPhone "Settings goes blank when flick-scrolled" bug (U5).
//
// Root cause: `overflow-x: hidden` on the iPhone `.workspace-panel-card` (and on
// `.settings-panel`) silently turns `overflow-y: visible` into `auto`, so the card became a
// second vertical scroll container around the panel body's own `.screen-scroll`. An
// absolutely positioned descendant of the static scroller (an `.sr-only` label) is laid out
// against the card, not the scroller, and gave the card ~650 px of scroll range. A fast
// flick that reaches the end of the inner scroller chains into the card, which scrolls the
// whole panel body up out of view and leaves the card's plain background below the header.

type ScrollAncestor = { selector: string; overflowY: string; scrollTop: number; scrollRange: number }

async function scrollChain(page: Page, panelId: string) {
  return page.evaluate((panelId) => {
    const host = document.querySelector(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
    const scroller = host?.querySelector('.screen-scroll')
    const panel = scroller?.firstElementChild
    if (!panel || !scroller) throw new Error(`${panelId} scroller not found`)
    const describe = (element: Element): ScrollAncestor => {
      const style = getComputedStyle(element)
      return {
        selector: `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}`,
        overflowY: style.overflowY,
        scrollTop: element.scrollTop,
        scrollRange: element.scrollHeight - element.clientHeight,
      }
    }
    const nested: ScrollAncestor[] = []
    for (let element: Element | null = panel; element && element !== scroller; element = element.parentElement) nested.push(describe(element))
    const ancestors: ScrollAncestor[] = []
    for (let element = scroller.parentElement; element && element !== document.documentElement; element = element.parentElement) ancestors.push(describe(element))
    return { scroller: describe(scroller), nested, ancestors }
  }, panelId)
}

function expectSingleScrollContainer(chain: Awaited<ReturnType<typeof scrollChain>>) {
  const userScrollable = (entry: ScrollAncestor) => /auto|scroll/.test(entry.overflowY)
  expect(chain.scroller.overflowY).toMatch(/auto|scroll/)
  expect(chain.nested.filter(userScrollable), 'no scroll container inside the panel body scroller').toEqual([])
  expect(chain.ancestors.filter(userScrollable), 'no scroll container around the panel body scroller').toEqual([])
  expect(chain.ancestors.filter((entry) => entry.scrollRange > 1), 'no ancestor of the panel scroller has scroll range').toEqual([])
}

async function settingsVisibility(page: Page) {
  return page.evaluate(() => {
    const scroller = document.querySelector('.settings-panel')?.closest('.screen-scroll')
    if (!scroller) throw new Error('settings scroller not found')
    const view = scroller.getBoundingClientRect()
    const clip = { top: Math.max(view.top, 0), bottom: Math.min(view.bottom, window.innerHeight) }
    const probeX = view.left + view.width / 2
    const probes = [0.25, 0.5, 0.75].map((fraction) => {
      const y = clip.top + (clip.bottom - clip.top) * fraction
      const hit = document.elementFromPoint(probeX, y)
      return Boolean(hit?.closest('.settings-panel'))
    })
    const visibleSections = [...document.querySelectorAll('.settings-section')].filter((section) => {
      const rect = section.getBoundingClientRect()
      return rect.bottom > clip.top && rect.top < clip.bottom && rect.height > 0
    }).length
    return { scrollerTop: Math.round(view.top), clipHeight: Math.round(clip.bottom - clip.top), probes, visibleSections, scrollTop: scroller.scrollTop, scrollRange: scroller.scrollHeight - scroller.clientHeight }
  })
}

async function flick(page: Page, deltaY: number) {
  const box = await page.locator('.settings-panel').evaluate((panel) => {
    const rect = panel.closest('.screen-scroll')!.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + Math.min(rect.height, window.innerHeight - rect.top) / 2 }
  })
  await page.mouse.move(box.x, box.y)
  await page.mouse.wheel(0, deltaY)
}

test.beforeEach(async ({ page }, testInfo) => {
  await installMobileNativeHarness(page, { deviceKind: testInfo.project.name === 'ipad' ? 'ipad' : 'iphone' })
  await openMobileApp(page)
})

test('Settings has exactly one vertical scroll container', async ({ page }) => {
  const panelId = await openMobileUtility(page, 'Settings')
  const chain = await scrollChain(page, panelId)
  expect(chain.scroller.scrollRange).toBeGreaterThan(0)
  expectSingleScrollContainer(chain)
})

for (const label of ['Guides', 'Models', 'History']) {
  test(`${label} (another long panel) has exactly one vertical scroll container`, async ({ page }) => {
    expectSingleScrollContainer(await scrollChain(page, await openMobileUtility(page, label)))
  })
}

test('fast flick-scrolling Settings end to end keeps every section rendered and visible', async ({ page }) => {
  const panelId = await openMobileUtility(page, 'Settings')
  const initial = await settingsVisibility(page)
  expect(initial.probes).toEqual([true, true, true])
  const sectionCount = await page.locator('.settings-section').count()
  expect(sectionCount).toBeGreaterThan(5)

  const seen = new Set<number>()
  const recordSeen = async () => {
    const indexes = await page.locator('.settings-section').evaluateAll((sections) => sections.flatMap((section, index) => {
      const scroller = section.closest('.screen-scroll')!.getBoundingClientRect()
      const rect = section.getBoundingClientRect()
      return rect.bottom > Math.max(scroller.top, 0) && rect.top < Math.min(scroller.bottom, window.innerHeight) ? [index] : []
    }))
    indexes.forEach((index) => seen.add(index))
  }
  await recordSeen()

  // Two fast ~700 pt flicks (the owner's repro), then keep flicking past the end so the
  // gesture would chain into any ancestor scroll container, then back to the top.
  // The flick count follows the panel's scroll range (Settings grows as sections are added), so
  // the down flicks always reach the end plus two past it, and the up flicks come all the way back.
  const flicksDown = Math.ceil((await scrollChain(page, panelId)).scroller.scrollRange / 700) + 2
  for (const deltaY of [...Array<number>(flicksDown).fill(700), ...Array<number>(flicksDown).fill(-700)]) {
    await flick(page, deltaY)
    await page.waitForTimeout(120)
    await recordSeen()
    const state = await settingsVisibility(page)
    expect(state.scrollerTop, 'the panel scroller itself never moves').toBe(initial.scrollerTop)
    expect(state.probes, `settings content under the viewport at scrollTop ${state.scrollTop}`).toEqual([true, true, true])
    expect(state.visibleSections).toBeGreaterThan(0)
  }

  expect(seen.size, 'every Settings section was on screen during the scroll').toBe(sectionCount)
  const chain = await scrollChain(page, panelId)
  expect(chain.ancestors.filter((entry) => entry.scrollTop !== 0)).toEqual([])
})

// UXIPHONE: on an iPhone 16 (393 pt) the People directory section was 486 pt wide — its
// token/test-lookup rows (a full-width input plus buttons, not wrapping) set the width of the
// section's implicit grid column, so text, fields and the Remove/Test lookup buttons ran off
// the right edge of the screen.
test('every Settings section fits the iPhone 16 screen width', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone width')
  await page.setViewportSize({ width: 393, height: 852 })
  await installMobileNativeHarness(page, { deviceKind: 'iphone', seedDemoVault: true })
  await openMobileApp(page)
  const settingsId = await openMobileUtility(page, 'Settings')
  const tooWide = await page.locator(`.workspace-tab-panel[data-panel-id="${settingsId}"] .screen-scroll`).evaluate((scroller) => {
    const limit = scroller.getBoundingClientRect().right
    return [...scroller.querySelectorAll<HTMLElement>('.settings-section')]
      .filter((section) => section.getBoundingClientRect().right > limit + 1 || section.scrollWidth > section.clientWidth + 1)
      .map((section) => `${section.querySelector('h2')?.textContent ?? section.className}: ${Math.round(section.scrollWidth)} pt`)
  })
  expect(tooWide).toEqual([])
})
