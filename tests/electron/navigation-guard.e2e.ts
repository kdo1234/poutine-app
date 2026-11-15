import { expect, test } from './electronTest'
import { launchPoutine } from './electronHarness'

// electron/navigationGuard.ts: the app's own renderer window must never
// navigate in-window to, or open a new window for, a foreign origin — even
// when a script inside the page (an untrusted synced note)
// tries to drive it there directly.

test('assigning window.location to a foreign origin does not navigate the app window', async () => {
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const { page } = app
    const before = page.url()
    expect(before).toContain('index.html')
    const dialogs: string[] = []
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type())
      void dialog.dismiss().catch(() => {})
    })

    await page.evaluate(() => {
      // The app's unsaved-data flush cancels every unload (useAppShellSideEffects), which
      // stopped this navigation before the Electron guard ever saw it — and Playwright's
      // default handling of that beforeunload "dialog" (Electron shows none) failed the
      // test. A script in the page can disarm that listener, so disarm it here too: the
      // navigation then reaches will-navigate, the guard under test.
      Object.defineProperty(BeforeUnloadEvent.prototype, 'preventDefault', { value: () => {}, configurable: true })
      Object.defineProperty(BeforeUnloadEvent.prototype, 'returnValue', { get: () => '', set: () => {}, configurable: true })
      window.location.href = 'https://example.invalid/'
    })
    await page.waitForTimeout(1_000)

    expect(dialogs).toEqual([])
    expect(page.url()).toBe(before)
  } finally {
    await app.close()
  }
})

test('window.open to a foreign origin creates no new window and does not navigate the app window', async () => {
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const { page } = app
    const before = page.url()
    const context = page.context()
    const pagesBefore = context.pages().length

    await page.evaluate(() => {
      window.open('https://example.invalid/', '_blank')
    })
    await page.waitForTimeout(1_000)

    expect(context.pages().length).toBe(pagesBefore)
    expect(page.url()).toBe(before)
    // The http(s) URL goes to the system browser — recorded by the harness, never opened
    // on the user's screen (electron/externalOpen.ts).
    expect(app.externalOpens()).toEqual([{ kind: 'open-external', target: 'https://example.invalid/' }])
  } finally {
    await app.close()
  }
})
