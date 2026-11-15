import { expect, test, type Page } from '@playwright/test'
import { formatLayoutIssues, lintMobileLayout, type LayoutIssue, type LayoutLintOptions } from '../support/mobileLayoutLint'
import { createMobileObject, installMobileNativeHarness, openMobileApp, showNativeKeyboard, waitForMotionToSettle, waitForPanelContent } from './mobileHarness'
import { at } from '../../src/test/at';

// UXIPHONE: the mobile layout lint (tests/support/mobileLayoutLint.ts) over the key iPhone
// surfaces at the iPhone 16 viewport (393×852 pt), in light and dark mode and at the largest
// text size (Settings → Text Size +50 %). Each surface must have no tap target under 44 pt,
// no overlapping or crowded targets, no text cut off without an ellipsis, nothing under the
// home indicator or keyboard, no sideways scrolling and no axe WCAG A/AA violation.
//
// The web view starts below the native navigation bar, so the top unsafe band is the
// status bar's only through that bar; the home indicator (34 pt) is emulated through the
// `--mobile-safe-area-bottom` token that `env(safe-area-inset-bottom)` feeds on a device.

const iphone16 = { width: 393, height: 852 }
const homeIndicator = 34
const keyboardHeight = 336
const lintOptions: LayoutLintOptions = {
  safeArea: { top: 0, bottom: homeIndicator },
}

type Variant = { name: string; theme: 'light' | 'dark'; fontScalePercent: number }
const variants: Variant[] = [
  { name: 'light', theme: 'light', fontScalePercent: 0 },
  { name: 'dark', theme: 'dark', fontScalePercent: 0 },
  { name: 'largest text', theme: 'light', fontScalePercent: 50 },
]

const tableNote = [
  '+++', 'format = "poutine.note.v1"', 'id = "note_lint_table"', 'createdAt = 2026-09-06T09:00:00.000Z',
  'updatedAt = 2026-09-06T09:00:00.000Z', 'pinned = false', 'archived = false', 'sequence = 0', 'people = []',
  'sourceQuoteText = ""', '+++', '# Budget table', '', 'Costs so far.', '', '| Item | Cost |', '| --- | --- |',
  '| Venue | 1200 |', '| Catering | 800 |', '', '- [ ] Pay deposit', '- [x] Book venue', '',
].join('\n')

async function openMenu(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
  await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
  await waitForMotionToSettle(page)
}

/** The id of the one panel the iPhone shows. */
async function activePanelId(page: Page) {
  return page.evaluate(() => document.querySelector<HTMLElement>('.workspace-tab-panel[data-panel-id]')?.dataset.panelId ?? '')
}

/**
 * Taps a slide-out menu row (by accessible-name prefix: "Sync" also matches "Sync" with its conflict
 * badge) and waits for its panel. The utility rows (Learn, Models, Sync, Guides) are named by their
 * text, not an aria-label.
 */
async function openFromMenu(page: Page, label: string) {
  const before = await activePanelId(page)
  await openMenu(page)
  await page.locator('.phone-slide-menu').getByRole('button', { name: new RegExp(`^${label}`) }).first().tap()
  await expect.poll(() => activePanelId(page)).not.toBe(before)
  const panelId = await activePanelId(page)
  await waitForPanelContent(page, panelId)
  return panelId
}

async function openList(page: Page, label: string) {
  const panelId = await openFromMenu(page, label)
  return page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
}

async function openFirstRow(page: Page, label: string) {
  const list = await openList(page, label)
  const listId = await activePanelId(page)
  await list.locator('.dock-row').first().tap()
  await expect.poll(() => activePanelId(page)).not.toBe(listId)
  await waitForPanelContent(page, await activePanelId(page))
}

async function focusNoteEditor(page: Page, selector: string) {
  await page.locator(`.markdown-body-editor[data-chrome="notes"] .markdown-body-content[contenteditable] ${selector}`).filter({ visible: true }).first().evaluate((element) => {
    const content = element.closest('.markdown-body-content[contenteditable]') as HTMLElement
    content.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    range.collapse(false)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await showNativeKeyboard(page, keyboardHeight)
  await waitForMotionToSettle(page)
}

/** Lints the screen, then pages through the visible panel's scroller so off-screen controls are linted too. */
async function lintWholeScreen(page: Page, options: LayoutLintOptions = {}) {
  const issues: LayoutIssue[] = await lintMobileLayout(page, { ...lintOptions, ...options })
  if (options.keyboardHeight) return issues
  const scroller = page.locator('.workspace-tab-panel[data-panel-id]:not([hidden]) .screen-scroll').last()
  if (await scroller.count() === 0) return issues
  const { height, clientHeight } = await scroller.evaluate((element) => ({ height: element.scrollHeight, clientHeight: element.clientHeight }))
  for (let top = clientHeight * 0.85; top < height - 10; top += clientHeight * 0.85) {
    await scroller.evaluate((element, next) => { element.scrollTop = next }, top)
    issues.push(...await lintMobileLayout(page, { ...lintOptions, ...options, skipRules: ['axe', 'scroll-end-obscured'] }))
  }
  await scroller.evaluate((element) => { element.scrollTop = 0 })
  const seen = new Set<string>()
  return issues.filter((issue) => {
    const key = `${issue.rule}|${issue.target}|${issue.detail}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

async function phoneOpenNote(page: Page) {
  const notes = await openList(page, 'Notes')
  await notes.getByText('Budget table', { exact: true }).first().tap()
  await page.locator('.markdown-body-editor[data-chrome="notes"] .markdown-body-content[contenteditable]').filter({ visible: true }).waitFor()
}

type Surface = { name: string; open: (page: Page) => Promise<unknown>; keyboard?: boolean; variants?: string[] }

// The note body is MDXEditor/Lexical (third-party editor internals, a documented exception in
// docs/ui-component-strategy.md): its table cells are unnamed contenteditable textboxes and
// its checklist items are role=checkbox children of the <ul>.
const surfaces: Surface[] = [
  { name: 'slide-out menu', open: (page) => openMenu(page) },
  { name: 'Tasks list', open: (page) => openList(page, 'Tasks') },
  { name: 'Projects list', open: (page) => openList(page, 'Projects'), variants: ['light'] },
  { name: 'Notes list', open: (page) => openList(page, 'Notes'), variants: ['light'] },
  { name: 'Calendar', open: (page) => openFromMenu(page, 'Calendar'), variants: ['light'] },
  { name: 'Search', open: (page) => openFromMenu(page, 'Search'), variants: ['light'] },
  { name: 'a task', open: (page) => openFirstRow(page, 'Tasks') },
  { name: 'a transcript', open: (page) => openFirstRow(page, 'Transcripts'), variants: ['light'] },
  { name: 'a person', open: (page) => openFirstRow(page, 'People'), variants: ['light'] },
  { name: 'a new task', open: (page) => createMobileObject(page, 'New task', 'Create task from sidebar') },
  { name: 'a new chat', open: (page) => createMobileObject(page, 'New chat', 'Create chat from sidebar'), variants: ['light'] },
  { name: 'Settings', open: (page) => openFromMenu(page, 'Settings') },
  { name: 'Sync', open: (page) => openFromMenu(page, 'Sync'), variants: ['light'] },
  { name: 'Guides', open: (page) => openFromMenu(page, 'Guides'), variants: ['light'] },
  { name: 'Learn', open: (page) => openFromMenu(page, 'Learn'), variants: ['light'] },
  // Review has no menu row: it is the Learn panel's Review tab.
  {
    name: 'Review',
    variants: ['light'],
    open: async (page) => {
      const learn = await openList(page, 'Learn')
      await learn.getByRole('tab', { name: /^Review/ }).tap()
      await waitForMotionToSettle(page)
    },
  },
  { name: 'Models', open: (page) => openFromMenu(page, 'Models'), variants: ['light'] },
  {
    name: 'a note while typing (keyboard pill)',
    keyboard: true,
    open: async (page) => {
      await phoneOpenNote(page)
      await focusNoteEditor(page, 'td')
    },
  },
  {
    name: 'a note, not typing (bottom toolbar)',
    open: async (page) => {
      await phoneOpenNote(page)
      await waitForMotionToSettle(page)
    },
  },
  {
    name: 'the quick-capture sheet',
    open: async (page) => {
      await page.getByRole('button', { name: 'Quick capture' }).tap()
      await page.getByRole('dialog', { name: 'Quick capture' }).waitFor()
      await waitForMotionToSettle(page)
    },
  },
]

for (const variant of variants) {
  test.describe(`iPhone 16 layout lint — ${variant.name}`, () => {
    test.use({ viewport: iphone16 })
    test.beforeEach(async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'iphone', 'iPhone layout (iPad has its own density)')
      await installMobileNativeHarness(page, {
        deviceKind: 'iphone',
        seedDemoVault: true,
        files: {
          'settings/app-settings.json': JSON.stringify({ theme: variant.theme, fontScalePercent: variant.fontScalePercent }),
          'note/note_lint_table.md': tableNote,
        },
      })
      await openMobileApp(page)
      await page.addStyleTag({ content: `.app-shell[data-device-class] { --mobile-safe-area-bottom: ${homeIndicator}px !important; }` })
    })

    for (const surface of surfaces) {
      if (surface.variants && !surface.variants.includes(variant.name)) continue
      test(surface.name, async ({ page }) => {
        await surface.open(page)
        const issues = await lintWholeScreen(page, {
          ...(surface.keyboard ? { keyboardHeight } : {})
        })
        expect(formatLayoutIssues(issues)).toEqual([])
      })
    }
  })
}

// UXIPAD: the same lint over the iPad Air 13-inch (M4) surfaces, portrait (1032×1376) and
// landscape (1376×1032), light and dark. The sidebar is always on screen, so every surface
// also lints it; the status bar (24 pt) and home indicator (20 pt) are emulated through the
// safe-area tokens. Panels open beside the Welcome panel (two columns in portrait).
const ipadStatusBar = 24
const ipadHomeIndicator = 20
const ipadLintOptions: LayoutLintOptions = {
  safeArea: { top: ipadStatusBar, bottom: ipadHomeIndicator },
}

type IPadVariant = { name: string; viewport: { width: number; height: number }; theme: 'light' | 'dark'; keyboardHeight: number }
const ipadVariants: IPadVariant[] = [
  { name: 'portrait light', viewport: { width: 1032, height: 1376 }, theme: 'light', keyboardHeight: 398 },
  { name: 'portrait dark', viewport: { width: 1032, height: 1376 }, theme: 'dark', keyboardHeight: 398 },
  { name: 'landscape light', viewport: { width: 1376, height: 1032 }, theme: 'light', keyboardHeight: 470 },
  { name: 'landscape dark', viewport: { width: 1376, height: 1032 }, theme: 'dark', keyboardHeight: 470 },
]

const ipadPanelIds = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.workspace-tab-panel[data-panel-id]')].map((panel) => panel.dataset.panelId ?? ''))

async function ipadOpen(page: Page, tap: () => Promise<void>) {
  const before = await ipadPanelIds(page)
  await tap()
  const opened = await page.waitForFunction((known) => [...document.querySelectorAll<HTMLElement>('.workspace-tab-panel[data-panel-id]')]
    .map((panel) => panel.dataset.panelId ?? '').find((id) => id && !known.includes(id) && id !== 'welcome'), before)
  const panelId = String(await opened.jsonValue())
  await waitForPanelContent(page, panelId)
  return page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
}

const ipadSidebar = (page: Page, label: string) => ipadOpen(page, () => page.locator('.sidebar nav button').filter({ hasText: new RegExp(`^${label}`) }).filter({ visible: true }).first().tap())
const ipadCreate = (page: Page, kind: string) => ipadOpen(page, () => page.locator(`.sidebar button[aria-label="Create ${kind} from sidebar"]`).first().tap())

async function ipadFirstRow(page: Page, label: string) {
  const list = await ipadSidebar(page, label)
  await ipadOpen(page, () => list.locator('.dock-row').first().tap())
}

async function ipadOpenNote(page: Page) {
  const notes = await ipadSidebar(page, 'Notes')
  await notes.getByText('Budget table', { exact: true }).first().tap()
  await page.locator('.markdown-body-editor[data-chrome="notes"] .markdown-body-content[contenteditable]').filter({ visible: true }).first().waitFor()
  await waitForMotionToSettle(page)
}

/** Lints the screen, then pages through each visible panel's scroller. */
async function lintIPadScreen(page: Page, options: LayoutLintOptions) {
  const issues: LayoutIssue[] = await lintMobileLayout(page, options)
  if (options.keyboardHeight) return issues
  const scrollers = page.locator('.workspace-tab-panel[data-panel-id]:not([hidden]) .screen-scroll')
  for (let index = 0; index < await scrollers.count(); index += 1) {
    const scroller = scrollers.nth(index)
    const { height, clientHeight } = await scroller.evaluate((element) => ({ height: element.scrollHeight, clientHeight: element.clientHeight }))
    if (clientHeight < 50) continue
    for (let top = clientHeight * 0.85; top < height - 10; top += clientHeight * 0.85) {
      await scroller.evaluate((element, next) => { element.scrollTop = next }, top)
      issues.push(...await lintMobileLayout(page, { ...options, skipRules: ['axe', 'scroll-end-obscured'] }))
    }
    await scroller.evaluate((element) => { element.scrollTop = 0 })
  }
  const seen = new Set<string>()
  return issues.filter((issue) => {
    const key = `${issue.rule}|${issue.target}|${issue.detail}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

type IPadSurface = { name: string; open: (page: Page, variant: IPadVariant) => Promise<unknown>; keyboard?: boolean; only?: string[] }
const ipadSurfaces: IPadSurface[] = [
  // Lints the settled screen, as every other surface does: right after launch the Welcome panel is
  // still fading in over its Loading placeholder, and axe reads that text mid-fade.
  { name: 'sidebar and Welcome', open: (page) => waitForPanelContent(page, 'welcome') },
  { name: 'Tasks list', open: (page) => ipadSidebar(page, 'Tasks') },
  { name: 'Notes list', open: (page) => ipadSidebar(page, 'Notes'), only: ['portrait light', 'landscape dark'] },
  { name: 'People list', open: (page) => ipadSidebar(page, 'People'), only: ['portrait light'] },
  { name: 'Calendar', open: (page) => ipadSidebar(page, 'Calendar') },
  { name: 'Search', open: (page) => ipadSidebar(page, 'Search'), only: ['portrait light', 'landscape light'] },
  { name: 'a task', open: (page) => ipadFirstRow(page, 'Tasks') },
  { name: 'a person', open: (page) => ipadFirstRow(page, 'People'), only: ['portrait light', 'landscape light'] },
  { name: 'a transcript', open: (page) => ipadFirstRow(page, 'Transcripts'), only: ['portrait light'] },
  { name: 'a new schedule', open: (page) => ipadCreate(page, 'routine'), only: ['portrait light'] },
  // A card has no sidebar create button: Learn → Cards → New card.
  {
    name: 'a new card',
    only: ['portrait light'],
    open: async (page) => {
      const learn = await ipadSidebar(page, 'Learn')
      await learn.getByRole('tab', { name: 'Cards' }).tap()
      await ipadOpen(page, () => learn.getByRole('button', { name: 'New card' }).tap())
    },
  },
  { name: 'Settings', open: (page) => ipadSidebar(page, 'Settings') },
  { name: 'Sync', open: (page) => ipadSidebar(page, 'Sync'), only: ['portrait light', 'landscape light'] },
  { name: 'Guides', open: (page) => ipadSidebar(page, 'Guides'), only: ['portrait light', 'landscape light'] },
  { name: 'Learn', open: (page) => ipadSidebar(page, 'Learn'), only: ['portrait light'] },
  { name: 'Tabs overview', open: (page) => ipadSidebar(page, 'Tabs'), only: ['portrait light', 'landscape light'] },
  {
    name: 'a note while typing (keyboard pill)',
    keyboard: true,
    open: async (page, variant) => {
      await ipadOpenNote(page)
      await focusNoteEditor(page, 'td')
      await showNativeKeyboard(page, variant.keyboardHeight)
      await waitForMotionToSettle(page)
    },
  },
  { name: 'a note, not typing', open: (page) => ipadOpenNote(page) },
  {
    name: 'the quick-capture sheet',
    only: ['portrait light', 'landscape dark'],
    open: async (page) => {
      await page.getByRole('button', { name: 'Quick capture' }).tap()
      await page.getByRole('dialog', { name: 'Quick capture' }).waitFor()
      await waitForMotionToSettle(page)
    },
  },
]

for (const variant of ipadVariants) {
  test.describe(`iPad Air 13" layout lint — ${variant.name}`, () => {
    test.use({ viewport: variant.viewport, hasTouch: true })
    test.beforeEach(async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'ipad', 'iPad layout')
      await installMobileNativeHarness(page, {
        deviceKind: 'ipad',
        seedDemoVault: true,
        files: {
          'settings/app-settings.json': JSON.stringify({ theme: variant.theme }),
          'note/note_lint_table.md': tableNote,
        },
      })
      await openMobileApp(page)
      await page.addStyleTag({ content: `.app-shell[data-device-class] { --mobile-safe-area-top: ${ipadStatusBar}px !important; --mobile-safe-area-bottom: ${ipadHomeIndicator}px !important; }` })
    })

    for (const surface of ipadSurfaces) {
      if (surface.only && !surface.only.includes(variant.name)) continue
      test(surface.name, async ({ page }) => {
        await surface.open(page, variant)
        const issues = await lintIPadScreen(page, {
          ...ipadLintOptions,
          // With the keyboard up it covers the bottom of the sidebar, as on the device.
          ...(surface.keyboard ? { keyboardHeight: variant.keyboardHeight, ignore: ['.sidebar'] } : {})
        })
        expect(formatLayoutIssues(issues)).toEqual([])
      })
    }
  })
}

// The notice tray (NoticeCard in .vault-error-tray) with a notice up, on both devices: its buttons
// keep AA contrast, and while typing the tray sits above the keyboard, not under it (Keyboard
// resize: none). The harness's device shows no notice, so these turn Location off.
type NoticeDevice = {
  project: 'iphone' | 'ipad'
  viewport: { width: number; height: number }
  safeAreaStyle: string
  lint: LayoutLintOptions
  keyboardHeight: number
  openNote: (page: Page) => Promise<unknown>
  lintScreen: (page: Page, options: LayoutLintOptions) => Promise<LayoutIssue[]>
}
const noticeDevices: NoticeDevice[] = [
  {
    project: 'iphone', viewport: iphone16, safeAreaStyle: `--mobile-safe-area-bottom: ${homeIndicator}px !important;`, lint: lintOptions,
    keyboardHeight, openNote: phoneOpenNote, lintScreen: lintWholeScreen,
  },
  {
    project: 'ipad', viewport: at(ipadVariants, 0).viewport, lint: ipadLintOptions, keyboardHeight: at(ipadVariants, 0).keyboardHeight,
    safeAreaStyle: `--mobile-safe-area-top: ${ipadStatusBar}px !important; --mobile-safe-area-bottom: ${ipadHomeIndicator}px !important;`,
    openNote: ipadOpenNote, lintScreen: lintIPadScreen,
  },
]

for (const device of noticeDevices) {
  test.describe(`${device.project} notice tray layout lint`, () => {
    test.use({ viewport: device.viewport, hasTouch: true })
    test.beforeEach(async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== device.project, `${device.project} layout`)
      await installMobileNativeHarness(page, {
        deviceKind: device.project,
        seedDemoVault: true,
        files: { 'note/note_lint_table.md': tableNote },
        overrides: { PoutineLanSync: { getHomeArrival: { enabled: false, homeSet: true, authorization: 'denied', locationRevoked: true } } },
      })
      await openMobileApp(page)
      await page.addStyleTag({ content: `.app-shell[data-device-class] { ${device.safeAreaStyle} }` })
    })

    test('a notice', async ({ page }) => {
      await page.getByRole('alert').filter({ hasText: 'Location access is off' }).waitFor()
      // The app's and a lazy panel's "Loading…" indicators (secondary text, under AA while they fade) are gone first.
      await page.locator('.progress-indicator').first().waitFor({ state: 'detached' })
      await waitForMotionToSettle(page)
      expect(formatLayoutIssues(await device.lintScreen(page, device.lint))).toEqual([])
    })

    test('a notice while typing', async ({ page }) => {
      await device.openNote(page)
      await page.getByRole('alert').filter({ hasText: 'Location access is off' }).waitFor()
      await focusNoteEditor(page, 'td')
      await showNativeKeyboard(page, device.keyboardHeight)
      await page.locator('.progress-indicator').first().waitFor({ state: 'detached' })
      await waitForMotionToSettle(page)
      const ignore = device.project === 'ipad' ? { ignore: ['.sidebar'] } : {}
      expect(formatLayoutIssues(await device.lintScreen(page, { ...device.lint, keyboardHeight: device.keyboardHeight, ...ignore }))).toEqual([])
    })
  })

  // FORK-CHOICE: a peer's push that forks from the head a conflict holds is the unrelated-history
  // chooser's notice, with both sides summed up and both answers, and an answer reaches the plugin.
  test.describe(`${device.project} forked-history question`, () => {
    test.use({ viewport: device.viewport, hasTouch: true })
    test.beforeEach(async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== device.project, `${device.project} layout`)
      const side = (commits: number, files: string[]) => ({ commits, fileCount: files.length, files })
      const question = {
        id: 'iphone_alex', device: 'iphone_alex', deviceName: 'Travel iPad', localHead: 'p', incomingHead: 'h', incomingRoots: [], cause: 'forked',
        askedAt: '2026-11-01T00:00:00Z', declined: false, localSide: side(1, ['objects/owned_by_b.toml', 'objects/task_1.toml']), incomingSide: side(1, ['objects/after_rollback.toml']),
      }
      await installMobileNativeHarness(page, {
        deviceKind: device.project,
        seedDemoVault: true,
        overrides: { PoutineSync: { listConflicts: { conflicts: [], heldDeletions: [], unrelatedHistories: [question] } } },
      })
      await openMobileApp(page)
      await page.addStyleTag({ content: `.app-shell[data-device-class] { ${device.safeAreaStyle} }` })
    })

    test('the chooser', async ({ page }) => {
      const notice = page.getByRole('alert').filter({ hasText: 'rolled back or rewritten' })
      await notice.waitFor()
      await expect(notice).toContainText('Held here: 1 change to 2 files')
      await page.locator('.progress-indicator').first().waitFor({ state: 'detached' })
      await waitForMotionToSettle(page)
      expect(formatLayoutIssues(await device.lintScreen(page, device.lint))).toEqual([])
      await expect(notice.getByRole('button', { name: 'Keep Held Changes' })).toBeVisible()
      await notice.getByRole('button', { name: "Use Travel iPad's" }).click()
      await expect.poll(() => page.evaluate(() => {
        const calls = (window as unknown as { __poutineMobileHarnessLastCalls: Record<string, { options: unknown }> }).__poutineMobileHarnessLastCalls
        return calls['PoutineSync.resolveUnrelatedHistory']?.options
      })).toMatchObject({ id: 'iphone_alex', decision: 'keepIncoming' })
    })
  })
}

test.describe('iPad Air 13" list rows', () => {
  test.use({ viewport: at(ipadVariants, 0).viewport, hasTouch: true })
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'iPad layout')
    await installMobileNativeHarness(page, { deviceKind: 'ipad', seedDemoVault: true })
    await openMobileApp(page)
  })

  // FLAKE-AB: a list row with only a title (a project row before the read model returns its task counts,
  // or a project with none) is still a 44 pt tap target on the first frame, not 32 pt.
  test('a title-only list row is at least 44 pt tall', async ({ page }) => {
    const height = await page.evaluate(() => {
      const row = document.createElement('button')
      row.className = 'dock-row'
      row.textContent = 'Product launch'
      document.querySelector('.app-shell')?.append(row)
      return row.getBoundingClientRect().height
    })
    expect(height).toBeGreaterThanOrEqual(44)
  })
})

// CHAT-WRAP: in a narrow chat panel the name field and the Project field wrap onto two rows
// instead of overlapping (.chat-panel-metadata-row has flex-wrap: wrap).
test.describe('iPad Air 13" narrow chat panel', () => {
  test.use({ viewport: at(ipadVariants, 0).viewport, hasTouch: true })
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'iPad layout')
    await installMobileNativeHarness(page, { deviceKind: 'ipad', seedDemoVault: true })
    await openMobileApp(page)
  })

  for (const width of [320, 360, 400]) {
    test(`the name and Project fields do not overlap at ${width} px`, async ({ page }) => {
      const panel = await ipadCreate(page, 'chat')
      const row = panel.locator('.chat-panel-metadata-row')
      await row.waitFor()
      await row.locator('> *').nth(1).waitFor()
      await panel.locator('.panel-body-chat').evaluate((body, px) => { body.style.width = `${px}px`; body.style.maxWidth = `${px}px` }, width)
      await waitForMotionToSettle(page)
      // Each field's painted extent: its own box plus every descendant, so content that spills out of a squeezed field counts.
      const rowRight = await row.evaluate((element) => element.getBoundingClientRect().right)
      const boxes = await row.evaluate((element) => [...element.children].map((child) => {
        const rects = [child, ...child.querySelectorAll('*')].map((node) => node.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0)
        return {
          name: child.className,
          left: Math.min(...rects.map((rect) => rect.left)),
          top: Math.min(...rects.map((rect) => rect.top)),
          right: Math.max(...rects.map((rect) => rect.right)),
          bottom: Math.max(...rects.map((rect) => rect.bottom))
        }
      }))
      expect(boxes.length).toBeGreaterThanOrEqual(2)
      const name = at(boxes, 0)
      const project = at(boxes, 1)
      const overlap = name.left < project.right && project.left < name.right && name.top < project.bottom && project.top < name.bottom
      expect(boxes.filter((box) => box.right > rowRight + 0.5), 'a field spills past the panel edge').toEqual([])
      expect(overlap, `name ${JSON.stringify(name)} vs project ${JSON.stringify(project)}`).toBe(false)
    })
  }
})
