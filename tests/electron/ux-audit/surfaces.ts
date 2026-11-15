// Every desktop surface the usability audit visits, as "open it from a clean workspace"
// steps. Shared by the opt-in full audit (surfaces.audit.ts) and the permanent layout-lint
// e2e (tests/electron/layout-lint.e2e.ts), which runs a key subset.
import type { Locator, Page } from '@playwright/test'
import { clickListRowTitle, listRowButton } from '../electronHarness'

export type AuditSurface = {
  id: string
  /** Open the surface from a clean workspace (no tabs, no overlays). */
  open: (page: Page) => Promise<void>
  /** CSS selector to lint (default: the open modal, else the whole window). */
  scope?: string
  /** A transient overlay (menu, popover): lint only it, re-open it after a resize. */
  overlay?: boolean
}

export const sidebarLists = [
  'Chats', 'People', 'Projects', 'Tasks', 'Notes', 'Transcripts', 'Papers', 'Sources', 'Routines',
  'Teams',
] as const

/** Sidebar "+" labels (aria "Create <x> from sidebar"). */
export const sidebarCreateLabels: Record<(typeof sidebarLists)[number], string> = {
  Chats: 'chat', People: 'person', Projects: 'project', Tasks: 'task', Notes: 'note', Transcripts: 'transcript',
  Papers: 'paper', Sources: 'source', Routines: 'routine',
  Teams: 'team',
}

export const utilityPanels = ['Calendar', 'Search', 'Settings', 'Learn', 'Models', 'Sync', 'Guides', 'History'] as const

/** The sidebar button, scrolled into view inside the sidebar's own scroller. */
function sidebarButton(page: Page, name: string): Locator {
  return page.locator('div.sidebar').getByRole('button', { name, exact: true }).first()
}

export async function clickSidebar(page: Page, name: string) {
  // Jobs and Learn carry a count ("Jobs (0)", "Learn (2)").
  const button = page.locator('div.sidebar').getByRole('button', { name: new RegExp(`^${name}( \\(\\d+\\))?$`, 'u') }).first()
  await button.scrollIntoViewIfNeeded()
  await button.click()
}

/** Close overlays and every open tab. */
export async function resetWorkspace(page: Page) {
  for (let attempt = 0; attempt < 2; attempt += 1) await page.keyboard.press('Escape')
  // A menu left open (with its click-catching layer) would swallow the tab close clicks.
  await page.evaluate(() => {
    for (const layer of Array.from(document.querySelectorAll('.open-panel-menu-layer'))) (layer as HTMLElement).click()
  })
  for (let guard = 0; guard < 40; guard += 1) {
    const close = page.locator('button[aria-label^="Close tab "]').first()
    if (await close.count() === 0) break
    await close.evaluate((button) => { (button as HTMLElement).click() }).catch(() => {})
  }
  await page.waitForTimeout(150)
}

/** Open a list row by clicking its title (a row's chips open other objects). */
export async function openRow(page: Page, title: string) {
  await clickListRowTitle(listRowButton(page, new RegExp(title.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u')))
}

async function openObject(page: Page, list: string, title: string) {
  await clickSidebar(page, list)
  await openRow(page, title)
  await page.waitForTimeout(400)
}

async function openCommandPalette(page: Page) {
  await page.getByRole('button', { name: 'Open command palette' }).click()
  await page.getByRole('dialog', { name: 'Command palette' }).waitFor()
}

async function runPaletteCommand(page: Page, query: string, option: RegExp) {
  await openCommandPalette(page)
  await page.getByRole('combobox', { name: 'Search commands' }).fill(query)
  await page.getByRole('option', { name: option }).first().click()
  await page.waitForTimeout(500)
}

const seededObjects: Array<{ id: string; list: string; title: string }> = [
  { id: 'task-panel', list: 'Tasks', title: 'Write the release notes' },
  { id: 'task-panel-subtask', list: 'Tasks', title: 'Collect changelog entries' },
  { id: 'note-panel', list: 'Notes', title: 'Launch checklist' },
  { id: 'project-panel', list: 'Projects', title: 'Product launch' },
  { id: 'person-panel', list: 'People', title: 'Alex Example' },
  { id: 'transcript-panel', list: 'Transcripts', title: 'Garden kickoff call' },
  { id: 'paper-grid-panel', list: 'Papers', title: 'Launch standup' },
  { id: 'paper-freeform-panel', list: 'Papers', title: 'Garden layout sketch' },
  { id: 'schedule-panel', list: 'Routines', title: 'Weekly review' },
]

/** Sidebar utilities shown only in advanced mode (eval and index tooling). */
const advancedUtilities = ['Pairs', 'Eval', 'Compare', 'Jobs', 'Files', 'Integrity', 'Schema', 'SQL'] as const

async function ensureAdvancedMode(page: Page) {
  const toggle = page.getByRole('button', { name: 'Switch to advanced mode' })
  if (await toggle.count() === 0) return
  await toggle.scrollIntoViewIfNeeded()
  await toggle.click()
  await page.getByRole('button', { name: 'Switch to basic mode' }).waitFor()
}

export const auditSurfaces: AuditSurface[] = [
  { id: 'welcome', open: async () => {} },
  ...sidebarLists.map((name): AuditSurface => ({ id: `list-${name.toLowerCase()}`, open: (page) => clickSidebar(page, name) })),
  ...sidebarLists.map((name): AuditSurface => ({
    id: `new-${sidebarCreateLabels[name]}`,
    open: async (page) => {
      const button = page.getByRole('button', { name: `Create ${sidebarCreateLabels[name]} from sidebar` })
      await button.scrollIntoViewIfNeeded()
      await button.click()
      await page.waitForTimeout(700)
    },
  })),
  ...utilityPanels.map((name): AuditSurface => ({ id: `utility-${name.toLowerCase()}`, open: async (page) => { await clickSidebar(page, name); await page.waitForTimeout(800) } })),
  // Review left the sidebar (item 99). The session is the Learn Review tab.
  {
    id: 'utility-review',
    open: async (page) => {
      await clickSidebar(page, 'Learn')
      await page.getByRole('tab', { name: /^Review/u }).click()
      await page.waitForTimeout(800)
    },
  },
  ...seededObjects.map((object): AuditSurface => ({ id: object.id, open: (page) => openObject(page, object.list, object.title) })),
  { id: 'two-groups-list-and-task', open: async (page) => { await clickSidebar(page, 'Tasks'); await openRow(page, 'Write the release notes'); await clickSidebar(page, 'Notes') } },
  // Two groups in the window: every panel gets about a third of a 1024 px window.
  ...(['Settings', 'Sync', 'Models', 'Learn'] as const).map((name): AuditSurface => ({
    id: `narrow-${name.toLowerCase()}`,
    open: async (page) => { await clickSidebar(page, 'Tasks'); await clickSidebar(page, name); await page.waitForTimeout(800) },
  })),
  { id: 'command-palette', overlay: true, open: openCommandPalette },
  {
    id: 'command-palette-query', overlay: true,
    open: async (page) => { await openCommandPalette(page); await page.getByRole('combobox', { name: 'Search commands' }).fill('garden') },
  },
  { id: 'quick-entry', overlay: true, open: (page) => runPaletteCommand(page, 'Quick Entry', /^Quick Entry/u) },
  { id: 'in-app-browser', open: (page) => runPaletteCommand(page, 'browser', /^Open browser/u) },
  {
    id: 'close-tabs-menu', overlay: true, scope: '[role="menu"]',
    open: async (page) => { await clickSidebar(page, 'Tasks'); await clickSidebar(page, 'Close Tabs') },
  },
  {
    id: 'sidebar-context-menu', overlay: true, scope: '[role="menu"]',
    open: async (page) => { const button = sidebarButton(page, 'Notes'); await button.click({ button: 'right' }) },
  },
  {
    id: 'task-row-context-menu', overlay: true, scope: '[role="menu"]',
    open: async (page) => {
      await clickSidebar(page, 'Tasks')
      await clickListRowTitle(listRowButton(page, /^Write the release notes/u), { button: 'right' })
    },
  },
  {
    id: 'tab-context-menu', overlay: true, scope: '.workspace-tab-context-menu',
    open: async (page) => { await clickSidebar(page, 'Tasks'); await page.getByRole('tab', { name: /^Tasks/u }).click({ button: 'right' }) },
  },
  {
    id: 'list-filter-popover', overlay: true, scope: '[aria-label$="list filters"]',
    open: async (page) => { await clickSidebar(page, 'Tasks'); await page.getByRole('button', { name: 'Tasks filter options' }).click() },
  },
  {
    id: 'panel-more-actions-menu', overlay: true, scope: '[role="menu"]',
    open: async (page) => {
      await clickSidebar(page, 'Tasks')
      await openRow(page, 'Write the release notes')
      await page.getByRole('region', { name: 'Write the release notes' }).getByRole('button', { name: 'More actions' }).click()
    },
  },
  {
    id: 'vault-switcher', overlay: true, scope: '[role="menu"]',
    open: async (page) => { const button = page.getByRole('button', { name: /^Switch vault/u }); await button.scrollIntoViewIfNeeded(); await button.click() },
  },
  {
    id: 'settings-tracker-mirror-form',
    open: async (page) => {
      await page.evaluate(() => { localStorage.setItem('poutine.trackerMirror.mockTracker', '1') })
      await clickSidebar(page, 'Settings')
      const section = page.getByRole('region', { name: 'Tracker mirror' })
      await section.scrollIntoViewIfNeeded()
      await section.getByRole('button', { name: 'Add link' }).click()
      await page.waitForTimeout(300)
    },
  },
  ...advancedUtilities.map((name): AuditSurface => ({
    id: `advanced-${name.toLowerCase()}`,
    open: async (page) => { await ensureAdvancedMode(page); await clickSidebar(page, name); await page.waitForTimeout(800) },
  })),
  {
    id: 'advanced-mode-sidebar',
    open: async (page) => { await ensureAdvancedMode(page); await page.waitForTimeout(500) },
  },
]
