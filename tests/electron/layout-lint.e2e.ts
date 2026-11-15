import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'
import { formatLayoutFindings, lintLayout } from '../support/layoutLint'
import { desktopLayoutLintExceptions } from './layoutLintExceptions'
import { collectHeaderActionOverlaps, scrollPanelBodies } from '../support/headerActionOverlap'
import { auditSurfaces, clickSidebar, openRow, resetWorkspace, sidebarLists, utilityPanels } from './ux-audit/surfaces'

// Layout lint over the key desktop surfaces (tests/support/layoutLint.ts): no overlapping
// or covered controls, no hit target under 24 px, no touching boxed controls, no text cut
// off without an ellipsis or tooltip, nothing unreachable off-window, and no axe-core
// WCAG A/AA violation — in light and dark mode, in a small (1024×700) window. The full
// sweep of every surface at two sizes is the opt-in `npm run ux:audit:mac`.

const knownExceptions = desktopLayoutLintExceptions

const keySurfaces = [
  'welcome', 'list-tasks', 'list-routines', 'task-panel', 'new-person', 'new-note', 'utility-calendar',
  'utility-settings', 'utility-history', 'utility-review', 'utility-models', 'in-app-browser', 'command-palette',
  'close-tabs-menu', 'narrow-settings',
]

let app: PoutineApp

test.beforeAll(async () => {
  app = await launchPoutine({ vault: 'seeded' })
  await app.page.setViewportSize({ width: 1024, height: 700 })
  await app.page.getByRole('button', { name: 'Close Tabs', exact: true }).waitFor()
})

test.afterAll(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

for (const id of keySurfaces) {
  test(`layout lint: ${id} (light + dark, 1024×700)`, async () => {
    const surface = auditSurfaces.find((candidate) => candidate.id === id)!
    const { page } = app
    await resetWorkspace(page)
    await surface.open(page)
    // No hover layer (dictation buttons, tooltips) from wherever the last click left the pointer.
    await page.mouse.move(1, 1)
    await page.waitForTimeout(400)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(200)
      const findings = await lintLayout(page, { scope: surface.scope, ignore: knownExceptions })
      expect(findings, `${id} (${colorScheme}):\n${formatLayoutFindings(findings)}`).toEqual([])
    }
    await page.emulateMedia({ colorScheme: null })
  })
}

test('the sidebar in a large window: Settings and the utility buttons are not under the footer', async () => {
  const { page } = app
  await resetWorkspace(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  try {
    await page.locator('div.sidebar nav').evaluate((nav) => { nav.scrollTop = 0 })
    await page.mouse.move(1, 1)
    const findings = await lintLayout(page, { scope: 'div.sidebar', axe: false, ignore: knownExceptions })
    expect(findings, formatLayoutFindings(findings)).toEqual([])
    const settings = page.locator('div.sidebar').getByRole('button', { name: 'Settings', exact: true })
    await settings.click({ trial: true, timeout: 2_000 })
  } finally {
    await page.setViewportSize({ width: 1024, height: 700 })
  }
})

test('Close Tabs: the menu items take the click and Escape closes the menu', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Tasks')
  await clickSidebar(page, 'Close Tabs')
  const menu = page.getByRole('menu', { name: /Open tabs/u })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await clickSidebar(page, 'Close Tabs')
  await page.getByRole('menuitem', { name: 'Close All Tabs' }).click({ timeout: 5_000 })
  await expect(page.getByRole('tab')).toHaveCount(0)
})

test('text fields use the control text size in every panel (chat, browser, Quick Entry, forms)', async () => {
  const { page } = app
  const fieldFontSizes = async () => await page.evaluate(() => [...document.querySelectorAll('.field-control :is(input:not([type="checkbox"]), textarea)')]
    .filter((field) => field.getBoundingClientRect().width > 0 && !field.closest('aside'))
    .map((field) => `${field.getAttribute('aria-label') ?? field.getAttribute('placeholder') ?? ''}: ${getComputedStyle(field).fontSize}`))
  const sizes: string[] = []
  for (const id of ['new-note', 'new-chat', 'in-app-browser', 'quick-entry']) {
    await resetWorkspace(page)
    await auditSurfaces.find((candidate) => candidate.id === id)!.open(page)
    sizes.push(...(await fieldFontSizes()).map((size) => `${id} › ${size}`))
  }
  await page.keyboard.press('Escape')
  expect(sizes.length).toBeGreaterThan(3)
  // Mac's --type-control-size is 13px.
  expect(sizes.filter((size) => !size.endsWith(': 13px'))).toEqual([])
})

test('keyboard focus is visible on the Settings vault and model choosers', async () => {
  const { page } = app
  await resetWorkspace(page)
  await clickSidebar(page, 'Settings')
  const panel = page.getByRole('region', { name: 'Settings' }).last()
  await panel.getByRole('button', { name: /^Open or create vault/u }).waitFor()
  const ringFor = async (name: RegExp) => {
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press('Tab')
      const hit = await page.evaluate((source) => {
        const element = document.activeElement as HTMLElement | null
        const label = element?.getAttribute('aria-label') ?? ''
        if (!element || !new RegExp(source, 'u').test(label)) return null
        const hasRing = (target: Element | null) => {
          if (!target) return false
          const style = getComputedStyle(target)
          return (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) || (style.boxShadow !== 'none' && style.boxShadow !== '')
        }
        return hasRing(element) || hasRing(element.closest('.settings-chooser-surface'))
      }, name.source)
      if (hit !== null) return hit
    }
    return 'not reached'
  }
  expect(await ringFor(/^Open or create vault/u)).toBe(true)
  expect(await ringFor(/^Model$/u)).toBe(true)
})

const headerOverlapDetails: Array<readonly [string, string]> = [
  ['Tasks', 'Write the release notes'],
  ['Notes', 'Launch checklist'],
  ['Projects', 'Product launch'],
  ['People', 'Alex Example'],
  ['Transcripts', 'Garden kickoff call'],
  ['Papers', 'Launch standup'],
  ['Papers', 'Garden layout sketch'],
  ['Routines', 'Weekly review'],
]

async function headerOverlaps(page: PoutineApp['page']): Promise<string[]> {
  await page.mouse.move(1, 1)
  const before = await page.evaluate(collectHeaderActionOverlaps)
  await page.evaluate(scrollPanelBodies)
  const after = await page.evaluate(collectHeaderActionOverlaps)
  return [...new Set([...before, ...after])]
}

for (const [width, height] of [[1360, 820], [700, 820]] as const) {
  test(`scrolled content stays clear of header actions at ${width}×${height}`, async () => {
    test.setTimeout(240_000)
    const { page } = app
    const failures: string[] = []
    try {
      await page.setViewportSize({ width, height })
      for (const label of [...sidebarLists, ...utilityPanels]) {
        await resetWorkspace(page)
        await clickSidebar(page, label)
        const hits = await headerOverlaps(page)
        if (hits.length) failures.push(`${label}: ${hits.join(' | ')}`)
      }
      for (const [list, title] of headerOverlapDetails) {
        await resetWorkspace(page)
        await clickSidebar(page, list)
        await openRow(page, title)
        const hits = await headerOverlaps(page)
        if (hits.length) failures.push(`${title}: ${hits.join(' | ')}`)
      }
      await resetWorkspace(page)
      await clickSidebar(page, 'Learn')
      const review = page.getByRole('tab', { name: /^Review/u })
      if (await review.count()) await review.click()
      const reviewHits = await headerOverlaps(page)
      if (reviewHits.length) failures.push(`Review: ${reviewHits.join(' | ')}`)
    } finally {
      await page.setViewportSize({ width: 1024, height: 700 })
    }
    expect(failures).toEqual([])
  })
}

test('scrolled content stays clear of header actions in a narrow split', async () => {
  const { page } = app
  try {
    await page.setViewportSize({ width: 1100, height: 520 })
    await resetWorkspace(page)
    await clickSidebar(page, 'Tasks')
    await openRow(page, 'Write the release notes')
    await clickSidebar(page, 'Notes')
    await openRow(page, 'Launch checklist')
    await clickSidebar(page, 'Chats')
    await page.getByRole('button', { name: 'Create chat from sidebar' }).click()
    await page.waitForTimeout(400)
    expect(await headerOverlaps(page)).toEqual([])
  } finally {
    await page.setViewportSize({ width: 1024, height: 700 })
  }
})
