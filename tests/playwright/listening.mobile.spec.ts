import type { Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { formatLayoutIssues, lintMobileLayout, type LayoutIssue, type LayoutLintOptions } from '../support/mobileLayoutLint'
import { installMobileNativeHarness, openMobileApp, openMobileUtility, waitForMotionToSettle } from './mobileHarness'
import { installedLearnPackFile } from '../support/learnPackFixture'

// Learn listening mode on iPhone and iPad (docs/learn/listening-mode-design.md, wave 3): the
// Listening screen's layout (44 pt targets, nothing overlapping, the mobile layout lint), the quiz
// state's Got it / Missed it, and the empty walk. On iOS native code plays the walk; here the fake
// bridge answers the `PoutineListeningPlayer` plugin with fixed player states, so the screen is
// driven exactly as the native player would drive it.

type PlayerState = Record<string, unknown>
const idle: PlayerState = {
  status: 'idle', awaitingAnswer: false, chapterIndex: 0, chapterCount: 0, segmentIndex: 0, sentenceIndex: 0,
  segmentElapsedMs: 0, chapterElapsedMs: 0, chapterDurationMs: 0, usesSystemVoice: false, rate: 1, pendingEventCount: 0,
}
/** What the native player reports while a review card's question waits for an answer. */
const quizPause: PlayerState = {
  ...idle, status: 'playing', awaitingAnswer: true, programId: 'lprog_mobile_fixture', chapterIndex: 1, chapterCount: 6,
  segmentElapsedMs: 4200, chapterElapsedMs: 4200, chapterDurationMs: 9800, chapterTitle: 'Review: Softmax', chapterKind: 'review',
  segmentTitle: 'Review: Softmax', segmentKind: 'quizFront', cardId: 'card_listen_softmax0',
}
/** After Got it: the answer (the card's back) plays. */
const answerPlaying: PlayerState = { ...quizPause, awaitingAnswer: false, segmentKind: 'quizBack', segmentElapsedMs: 0 }

const player = {
  state: idle,
  load: quizPause,
  command: answerPlaying,
  setSpeed: quizPause,
  unload: idle,
  drainEvents: { events: [] },
}

type Device = { project: 'iphone' | 'ipad'; viewport: { width: number; height: number }; safeArea: { top: number; bottom: number } }
const devices: Device[] = [
  // iPhone 16, portrait; the web view starts below the native nav bar, the home indicator is 34 pt.
  { project: 'iphone', viewport: { width: 393, height: 852 }, safeArea: { top: 0, bottom: 34 } },
  // iPad Air 13-inch (M4), portrait: status bar 24 pt, home indicator 20 pt.
  { project: 'ipad', viewport: { width: 1032, height: 1376 }, safeArea: { top: 24, bottom: 20 } },
]

/** A spoken file with no units: nothing in the pack can be heard, so a walk has nothing in it. */
const silentSpokenModule = `export default ${JSON.stringify({ format: 'poutine.learn_spoken.v1', scriptRulesVersion: 'mobile-spec', units: {} })}`

async function openListen(page: Page) {
  await openMobileUtility(page, 'Learn')
  const panel = page.locator('.learn-panel').filter({ visible: true }).first()
  await panel.locator('.learn-panel-nav').getByRole('button', { name: 'Listen' }).tap()
  const listen = page.getByRole('region', { name: 'Listen' })
  await expect(listen.getByRole('button', { name: /^Start a \d+ min walk$/u })).toBeEnabled({ timeout: 30_000 })
  await waitForMotionToSettle(page)
  return listen
}

/** Lints the screen, then pages through each visible panel scroller so off-screen controls are linted too. */
async function lintScreen(page: Page, options: LayoutLintOptions) {
  const issues: LayoutIssue[] = await lintMobileLayout(page, options)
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

async function lastPlayerCall(page: Page, method: string) {
  return await page.evaluate((key) => (window as unknown as { __poutineMobileHarnessLastCalls: Record<string, { options: unknown } | undefined> }).__poutineMobileHarnessLastCalls[key]?.options ?? null, `PoutineListeningPlayer.${method}`)
}

for (const device of devices) {
  test.describe(`Listening screen — ${device.project}`, () => {
    test.use({ viewport: device.viewport, hasTouch: true })
    const lintOptions: LayoutLintOptions = { safeArea: device.safeArea }

    test.beforeEach(async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== device.project, `${device.project} layout`)
      // The bundled pack is installed: without it Learn shows only the library (no Listen view).
      const learnpack = installedLearnPackFile()
      await installMobileNativeHarness(page, { deviceKind: device.project, seedDemoVault: true, files: { [learnpack.path]: learnpack.text }, overrides: { PoutineListeningPlayer: player } })
    })

    async function open(page: Page) {
      await openMobileApp(page)
      await page.addStyleTag({ content: `.app-shell[data-device-class] { --mobile-safe-area-top: ${device.safeArea.top}px !important; --mobile-safe-area-bottom: ${device.safeArea.bottom}px !important; }` })
      return await openListen(page)
    }

    test('the setup and quiz screens pass the layout lint, and Got it goes to the native player', async ({ page }) => {
      const listen = await open(page)
      await expect(listen.getByRole('group', { name: 'Walk length' }).getByRole('button')).toHaveCount(3)
      expect(formatLayoutIssues(await lintScreen(page, lintOptions))).toEqual([])

      await listen.getByRole('button', { name: '15 min', exact: true }).tap()
      await listen.getByRole('button', { name: 'Start a 15 min walk' }).tap()
      // The walk went to the native player, which reports the quiz pause. The walk is built
      // asynchronously, so the load call can land after the tap resolves.
      type LoadOptions = { program?: { chapters?: unknown[] }; audioBaseUrl?: string; autoplay?: boolean } | null
      await expect.poll(async () => (await lastPlayerCall(page, 'load') as LoadOptions)?.audioBaseUrl).toBe('learn-audio')
      const loaded = await lastPlayerCall(page, 'load') as LoadOptions
      expect(loaded?.autoplay).toBe(true)
      expect(loaded?.program?.chapters?.length ?? 0).toBeGreaterThan(0)

      const listening = page.getByRole('region', { name: 'Listening' })
      await expect(listening.locator('.learn-listening-chapter')).toHaveText('Review: Softmax')
      await expect(listening.locator('.learn-listening-section')).toHaveText('Did you get it?')
      const answer = listening.getByRole('group', { name: 'Answer' })
      await expect(answer.getByRole('button', { name: 'Got it' })).toBeVisible()
      await expect(answer.getByRole('button', { name: 'Missed it' })).toBeVisible()
      await expect(listening.getByRole('button', { name: 'Pause' })).toBeVisible()
      await waitForMotionToSettle(page)
      expect(formatLayoutIssues(await lintScreen(page, lintOptions))).toEqual([])

      await answer.getByRole('button', { name: 'Got it' }).tap()
      expect(await lastPlayerCall(page, 'command')).toEqual({ name: 'gotIt' })
      // The answer plays: no more Got it / Missed it.
      await expect(listening.getByRole('group', { name: 'Answer' })).toHaveCount(0)
      await expect(listening.locator('.learn-listening-chapter')).toHaveText('Review: Softmax')
    })

    test('an empty walk says there is nothing to listen to and plays nothing', async ({ page }) => {
      await page.route(/\/learnSpoken\.generated\.json(\?.*)?$/u, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: silentSpokenModule }))
      const listen = await open(page)
      await listen.getByRole('button', { name: 'Start a 15 min walk' }).tap()
      await expect(listen.getByText('Nothing to listen to right now', { exact: false })).toBeVisible()
      await expect(listen.getByText('Read later (nothing to hear on these pages):')).toBeVisible()
      // Nothing was handed to the player, and the screen stays on setup.
      expect(await lastPlayerCall(page, 'load')).toBeNull()
      await expect(page.getByRole('region', { name: 'Listening' })).toHaveCount(0)
      await waitForMotionToSettle(page)
      expect(formatLayoutIssues(await lintScreen(page, lintOptions))).toEqual([])
    })
  })
}
