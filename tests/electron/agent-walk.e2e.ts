import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './electronTest'
import { errorNoticeReport, launchPoutine, launchWithControlSocket, realProfileWrites, removeTempRoot, testControl, type PoutineApp } from './electronHarness'
import { desktopLayoutLintExceptions } from './layoutLintExceptions'
import { clickSidebar, resetWorkspace } from './ux-audit/surfaces'
import { formatLayoutFindings, lintLayout } from '../support/layoutLint'
import { floatingLayerScope, randomWalk, walkConfig, type PlatformAction, type WalkPlatform } from '../support/agentWalk'

// Agent QA on the desktop app (tests/support/agentWalk.ts): seeded random UI walks over the
// built Electron app (temp profile, fake home, seeded demo vault, window on the secondary
// display), checking after every step that the invariant monitors recorded nothing, no
// error boundary or blank screen showed, nothing was logged to the console as an error,
// and the layout lint is clean. After each walk a few canonical screens are compared with
// committed baselines. Quick mode is part of `npm run test:e2e:electron`; the nightly mode
// (`npm run test:walk:nightly`) walks many more seeds. A failure prints the seed and the
// step trace; replay it with `POUTINE_WALK_SEED=<seed> npx playwright test --config
// playwright.electron.config.ts agent-walk`.

const config = walkConfig({ quickSeeds: [1, 2, 3], quickSteps: 30, nightlySteps: 80, nightlyBase: 1000 })

/** Shortcuts the renderer handles (menu-only accelerators never reach the page over CDP). */
const shortcuts = [
  'Escape', 'Tab', 'Shift+Tab', 'Enter', 'ArrowDown', 'ArrowUp', 'Meta+k', 'Meta+f', 'Meta+g', 'Meta+1', 'Meta+2', 'Meta+3',
  'Meta+4', 'Meta+5', 'Meta+9', 'Meta+Shift+t', 'Meta+Shift+n', 'Meta+z', 'Control+Tab', 'Meta+Shift+h', 'Meta+Shift+y',
]

const desktop: WalkPlatform = {
  name: 'desktop',
  input: 'mouse',
  platformActions: async () => shortcuts.map((keys): PlatformAction => ({ label: `key ${keys}`, run: (page) => page.keyboard.press(keys) })),
  back: async (page) => {
    await page.keyboard.press('Escape')
    return 'Escape'
  },
  lint: async (page) => {
    // No hover layer from wherever the last click left the pointer.
    await page.mouse.move(1, 1)
    await page.waitForTimeout(150)
    const scope = await floatingLayerScope(page)
    const findings = await lintLayout(page, { axe: false, ignore: desktopLayoutLintExceptions, ...(scope ? { scope } : {}) })
    return findings.length > 0 ? formatLayoutFindings(findings).split('\n') : []
  },
  // The hermetic profile points Ollama at 127.0.0.1:9, which Chromium refuses as an unsafe port.
  consoleNoise: [/ERR_UNSAFE_PORT/u],
  replay: (seed, steps) => `POUTINE_WALK_SEED=${seed} POUTINE_WALK_STEPS=${steps} POUTINE_E2E_SKIP_BUILD=1 npx playwright test --config playwright.electron.config.ts agent-walk`,
}

function watchConsole(page: Page, into: string[]) {
  page.on('console', (message) => { if (message.type() === 'error') into.push(`${message.text()} (${message.location().url})`) })
  page.on('pageerror', (error) => into.push(`pageerror: ${error.message}`))
  // Intercepted (no native panel is shown) and left unanswered.
  page.on('filechooser', () => {})
  page.on('dialog', (dialog) => { into.push(`js-dialog: ${dialog.message().slice(0, 120)}`); void dialog.dismiss().catch(() => {}) })
}

/**
 * The canonical screens compared against baselines after each walk: chrome that does not
 * depend on what the walk created (the sidebar's top, a new note). The build badge
 * (commit SHA) is masked.
 */
async function canonicalScreens(page: Page, socket: string) {
  // The walk can leave an edit that can never be saved (nonsense typed into a field). Closing that tab asks "Close without
  // saving?" (A5) and the harness cancels every native question, so each question is answered "Close and discard" here.
  for (let attempt = 0; attempt < 30 && (attempt === 0 || await page.getByRole('tab').count() > 0); attempt += 1) {
    await testControl(socket, 'native-dialog.answer-message-box', { button: 'Close and discard' })
    await resetWorkspace(page)
  }
  // Anything resetWorkspace left (a tab it could not reach) goes through Close All Tabs.
  if (await page.getByRole('tab').count() > 0) {
    await clickSidebar(page, 'Close Tabs')
    await page.getByRole('menuitem', { name: 'Close All Tabs' }).click()
  }
  // The walk may have hidden the sidebar or scrolled it.
  const show = page.getByRole('button', { name: 'Show left sidebar' })
  if (await show.count() > 0) await show.first().click()
  await page.locator('div.sidebar nav').evaluate((nav) => { nav.scrollTop = 0 })
  // A walk can leave focus on a person pill. Closing that panel used to keep
  // "Open …" painted over the sidebar, and the scroll above kept the overlay bar up.
  await page.evaluate(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  })
  await page.mouse.move(700, 690)
  await expect(page.locator('.app-hover-tooltip')).toBeHidden()
  await page.waitForTimeout(1000)
  const options = { maxDiffPixelRatio: 0.02, animations: 'disabled' as const, caret: 'hide' as const, mask: [page.locator('.sidebar-branch-badge')] }
  await expect(page).toHaveScreenshot('desktop-sidebar.png', { ...options, clip: { x: 0, y: 0, width: 240, height: 480 } })
  // A new note: its fields and toolbar come from the schema, not from the vault's data.
  const create = page.getByRole('button', { name: 'Create note from sidebar' })
  await create.scrollIntoViewIfNeeded()
  await create.click()
  const note = page.locator('.workspace-tab-panel:not([hidden])').last()
  await note.getByText('Start writing').waitFor()
  await page.mouse.move(700, 690)
  await page.waitForTimeout(500)
  // A fixed-size region from the panel's corner: the sidebar's width follows its content.
  const box = (await note.boundingBox())!
  await expect(page).toHaveScreenshot('desktop-new-note.png', { ...options, clip: { x: box.x, y: box.y, width: 700, height: 380 } })
}

for (const seed of config.seeds) {
  test(`random UI walk: seed ${seed}, ${config.steps} steps`, async () => {
    test.setTimeout(60_000 + config.steps * 6_000)
    const { app, socket } = await launchWithControlSocket({ vault: 'seeded' })
    const consoleErrors: string[] = []
    try {
      const { page } = app
      page.setDefaultTimeout(5_000)
      watchConsole(page, consoleErrors)
      await page.setViewportSize({ width: 1024, height: 700 })
      await page.getByRole('button', { name: 'Close Tabs', exact: true }).waitFor({ timeout: 30_000 })
      await page.waitForTimeout(1_000)
      const result = await randomWalk(page, { seed, steps: config.steps, platform: desktop, consoleErrors, log: process.env.POUTINE_WALK_VERBOSE === '1' || process.env.POUTINE_WALK_SURVEY === '1' ? console.log : undefined, survey: process.env.POUTINE_WALK_SURVEY === '1', onSurveyProblem: async (step) => { await page.screenshot({ path: test.info().outputPath(`survey-seed${seed}-step${step}.png`) }).catch(() => {}) } })
        .catch(async (error: unknown) => {
          // The screen the failing step left, next to the trace (CDP capture, not a screen grab).
          await page.screenshot({ path: test.info().outputPath('walk-failure.png') }).catch(() => {})
          // An occluding error notice names what threw (S31f).
          const notices = await errorNoticeReport(app)
          if (notices && error instanceof Error) error.message = `${error.message}\n${notices}`
          throw error
        })
      test.info().annotations.push({ type: 'walk', description: `seed ${seed}: ${result.trace.length} steps, ${result.screens.size} distinct screens` })
      await canonicalScreens(page, socket).catch(async (error: unknown) => {
        await page.screenshot({ path: test.info().outputPath('canonical-failure.png') }).catch(() => {})
        throw error
      })
    } finally {
      await app.close()
    }
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  })
}

/** A task file's field, read from the vault the walk's app writes. */
function taskField(app: PoutineApp, id: string, field: string): string | null {
  const text = readFileSync(join(app.vaultPath ?? '', 'task', `${id}.toml`), 'utf8')
  return new RegExp(`^${field} = (.+)$`, 'mu').exec(text)?.[1]?.replace(/^"|"$/gu, '') ?? null
}

// X8 / J12-1: every drag-only structural edit has a keyboard path. Option-Down reorders a task
// in its project, Option-Right makes it a subtask of the row above, and Option-Left (from the
// parent task's subtasks) moves it out again; each is the drag's own write, checked in the file.
test('keyboard-only reorder, indent and outdent of a project task', async () => {
  test.setTimeout(120_000)
  const app: PoutineApp = await launchPoutine({ vault: 'seeded' })
  try {
    const { page } = app
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByRole('button', { name: 'Close Tabs', exact: true }).waitFor({ timeout: 30_000 })
    await clickSidebar(page, 'Projects')
    await page.getByRole('treeitem', { name: /^Community garden/u }).first().click()
    const project = page.getByRole('region', { name: /^Community garden$/u })
    const seeds = project.getByRole('button', { name: /^Order tomato seeds/u }).first()
    await seeds.focus()
    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(() => Number(taskField(app, 'task_demo_order_seeds', 'sequence')) > Number(taskField(app, 'task_demo_water_rota', 'sequence'))).toBe(true)

    const water = project.getByRole('button', { name: /^Draft a watering rota/u }).first()
    const seedsRow = project.getByRole('button', { name: /^Order tomato seeds/u }).first()
    // The file can move before the row does. Indent of the top sibling is a no-op, so wait until
    // seeds is painted below water, then press the row itself (focus stays on it).
    await expect.poll(async () => {
      const seedsBox = await seedsRow.boundingBox()
      const waterBox = await water.boundingBox()
      return seedsBox !== null && waterBox !== null && seedsBox.y > waterBox.y
    }).toBe(true)
    await seedsRow.press('Alt+ArrowRight')
    await expect.poll(() => taskField(app, 'task_demo_order_seeds', 'parentTaskId')).toBe('task_demo_water_rota')

    await project.getByRole('button', { name: /^Draft a watering rota/u }).first().click()
    const parent = page.getByRole('region', { name: /^Draft a watering rota$/u })
    await parent.getByRole('button', { name: /^Order tomato seeds/u }).first().focus()
    await page.keyboard.press('Alt+ArrowLeft')
    await expect.poll(() => taskField(app, 'task_demo_order_seeds', 'parentTaskId')).toBeNull()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
