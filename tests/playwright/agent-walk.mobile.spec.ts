import type { Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { createMobileObject, installMobileNativeHarness, openMobileApp, waitForMotionToSettle } from './mobileHarness'
import { floatingLayerScope, randomWalk, walkConfig, type PlatformAction, type WalkPlatform } from '../support/agentWalk'
import { formatLayoutIssues, lintMobileLayout } from '../support/mobileLayoutLint'

// Agent QA on the mobile build (tests/support/agentWalk.ts): seeded random UI walks in
// Playwright WebKit with the faked native bridge (mobileHarness.ts), at the iPhone 16
// (393×852) and iPad Air 13-inch (1024×1366) sizes. Every step is checked for invariant
// violations, error boundaries, blank screens, console errors and a clean mobile layout
// lint; after each walk a few canonical screens are compared with committed baselines.
// Quick mode is part of `npm run test:e2e:mobile`; `npm run test:walk:nightly` walks many
// more seeds. Replay a failure with `POUTINE_WALK_SEED=<seed> npx playwright test --config
// playwright.mobile.config.ts agent-walk --project <iphone|ipad>`.

const config = walkConfig({ quickSeeds: [11, 12], quickSteps: 25, nightlySteps: 60, nightlyBase: 2000 })

const sizes = { iphone: { width: 393, height: 852 }, ipad: { width: 1024, height: 1366 } } as const
const homeIndicator = 34

type NavBarCall = { options: { actions?: Array<{ id: string; label: string; disabled?: boolean }> }; seq: number }

/** The iPhone's native nav bar: the menu button, and the current action buttons (the harness records what the app set). */
async function navBarActions(page: Page): Promise<PlatformAction[]> {
  const current = await page.evaluate(() => {
    const calls = (window as unknown as { __poutineMobileHarnessLastCalls?: Record<string, NavBarCall | undefined> }).__poutineMobileHarnessLastCalls ?? {}
    const set = calls['PoutineNavBar.setActionButtons']
    const cleared = calls['PoutineNavBar.clearEllipsisButton']
    if (!set || (cleared && cleared.seq > set.seq)) return []
    return (set.options.actions ?? []).filter((action) => !action.disabled).map((action) => ({ id: action.id, label: action.label }))
  })
  const fire = (name: string, detail: unknown) => async (target: Page) => {
    await target.evaluate(({ name: eventName, detail: eventDetail }) => window.dispatchEvent(new CustomEvent(eventName, { detail: eventDetail })), { name, detail })
  }
  return [
    { label: 'nav bar Menu', run: fire('poutineNavBarMenuTap', {}) },
    ...current.map((action): PlatformAction => ({ label: `nav bar ${action.label} (${action.id})`, run: fire('poutineNavBarActionTap', { id: action.id }) })),
  ]
}

function mobilePlatform(project: 'iphone' | 'ipad'): WalkPlatform {
  return {
    name: project,
    input: 'touch',
    platformActions: project === 'iphone' ? navBarActions : async () => [],
    back: async (page) => {
      // iPhone: the nav bar's close/back action when the screen has one; otherwise (and on
      // iPad, whose sidebar is always there) Escape from a hardware keyboard.
      if (project === 'iphone') {
        const close = (await navBarActions(page)).find((action) => /close|back|done/iu.test(action.label))
        if (close) {
          await close.run(page)
          return close.label
        }
      }
      await page.keyboard.press('Escape')
      return 'Escape'
    },
    lint: async (page) => {
      const scope = await floatingLayerScope(page)
      const issues = await lintMobileLayout(page, {
        ...(scope ? { scope } : {}),
        safeArea: { top: 0, bottom: project === 'iphone' ? homeIndicator : 0 },
        // axe runs in the layout-lint spec per surface; scroll ends are checked there too. Every
        // control is at least 44 pt on iPhone and iPad (A11-8), so the size rules run on both.
        skipRules: ['axe', 'scroll-end-obscured'],
      })
      return formatLayoutIssues(issues)
    },
    // Learn's Python kernel: public/pyodide is vendored by the mobile build
    // (scripts/learn-vendor-pyodide.mjs), not by the Vite dev server these specs run on.
    consoleNoise: [/404 \(Not Found\) \(http:\/\/127\.0\.0\.1:\d+\/pyodide\//u],
    replay: (seed, steps) => `POUTINE_WALK_SEED=${seed} POUTINE_WALK_STEPS=${steps} npx playwright test --config playwright.mobile.config.ts agent-walk --project ${project}`,
  }
}

/**
 * End-of-walk screens compared with baselines: a new note (fields and toolbar come from the
 * schema) and the navigation (iPhone slide-out menu / iPad sidebar top; the build badge
 * masked). The app is reloaded first (the harness serves a fresh copy of the demo vault), so
 * the screens do not depend on what the walk opened, typed or left on screen.
 */
async function canonicalScreens(page: Page, project: 'iphone' | 'ipad') {
  const options = { maxDiffPixelRatio: 0.02, animations: 'disabled' as const, caret: 'hide' as const, mask: [page.locator('.sidebar-branch-badge')] }
  await openMobileApp(page)
  if (project === 'iphone') await page.addStyleTag({ content: `.app-shell[data-device-class] { --mobile-safe-area-bottom: ${homeIndicator}px !important; }` })
  await waitForMotionToSettle(page)
  const noteId = await createMobileObject(page, 'New note', 'Create note from sidebar')
  const note = page.locator(`.workspace-tab-panel[data-panel-id="${noteId}"]`)
  await note.getByText('Start writing').first().waitFor()
  await waitForMotionToSettle(page)
  await expect(note).toHaveScreenshot(`${project}-new-note.png`, options)
  if (project === 'iphone') {
    if (await page.locator('.phone-slide-menu.phone-slide-menu-open').count() === 0) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
    }
    const menu = page.locator('.phone-slide-menu.phone-slide-menu-open')
    await menu.waitFor()
    await menu.evaluate((element) => { for (const scroller of [element, ...Array.from(element.querySelectorAll('*'))]) scroller.scrollTop = 0 })
    await waitForMotionToSettle(page)
    await expect(page).toHaveScreenshot('iphone-menu.png', { ...options, clip: { x: 0, y: 0, width: 393, height: 520 } })
  } else {
    await page.locator('.sidebar nav').first().evaluate((nav) => { nav.scrollTop = 0 })
    await expect(page).toHaveScreenshot('ipad-sidebar.png', { ...options, clip: { x: 0, y: 0, width: 300, height: 700 } })
  }
}

for (const seed of config.seeds) {
  test(`random UI walk: seed ${seed}, ${config.steps} steps`, async ({ page }, testInfo) => {
    const project = testInfo.project.name as 'iphone' | 'ipad'
    test.setTimeout(90_000 + config.steps * 5_000)
    page.setDefaultTimeout(15_000)
    await page.setViewportSize(sizes[project])
    await installMobileNativeHarness(page, { deviceKind: project, seedDemoVault: true, nativeWriteEvents: true })
    const consoleErrors: string[] = []
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(`${message.text()} (${message.location().url})`) })
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
    page.on('dialog', (dialog) => {
      // The end-of-walk reload may meet the app's unsaved-changes guard: leave anyway.
      if (dialog.type() === 'beforeunload') {
        void dialog.accept().catch(() => {})
        return
      }
      consoleErrors.push(`js-dialog: ${dialog.message().slice(0, 120)}`)
      void dialog.dismiss().catch(() => {})
    })
    // A walk must never navigate the web view away from the app.
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame() && !frame.url().startsWith(testInfo.project.use.baseURL ?? 'http://127.0.0.1')) consoleErrors.push(`navigated away to ${frame.url()}`) })
    await openMobileApp(page)
    if (project === 'iphone') await page.addStyleTag({ content: `.app-shell[data-device-class] { --mobile-safe-area-bottom: ${homeIndicator}px !important; }` })
    await waitForMotionToSettle(page)
    const survey = process.env.POUTINE_WALK_SURVEY === '1'
    const result = await randomWalk(page, {
      seed, steps: config.steps, platform: mobilePlatform(project), consoleErrors, survey,
      log: survey || process.env.POUTINE_WALK_VERBOSE === '1' ? console.log : undefined,
      onSurveyProblem: async (step) => { await page.screenshot({ path: testInfo.outputPath(`survey-${project}-seed${seed}-step${step}.png`) }).catch(() => {}) },
    })
      .catch(async (error: unknown) => {
        await page.screenshot({ path: testInfo.outputPath('walk-failure.png') }).catch(() => {})
        throw error
      })
    testInfo.annotations.push({ type: 'walk', description: `${project} seed ${seed}: ${result.trace.length} steps, ${result.screens.size} distinct screens` })
    await canonicalScreens(page, project)
  })
}
