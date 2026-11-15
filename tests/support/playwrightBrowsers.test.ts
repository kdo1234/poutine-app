// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

// The config only needs `defineConfig` and the device presets; the real @playwright/test can't load
// inside Vitest.
vi.mock('@playwright/test', () => ({
  defineConfig: <T>(config: T) => config,
  devices: new Proxy({}, { get: () => ({ defaultBrowserType: 'chromium' }) }),
}))
const { default: webConfig } = await import('../../playwright.config')
const { default: mobileConfig } = await import('../../playwright.mobile.config')

describe('Playwright browser suites', () => {
  // Google Chrome (`channel: 'chrome'`) starts GoogleUpdater --wake-all and a crashpad handler that
  // inherit the browser's stderr and outlive it; Playwright waits for that stdio to close, so every
  // worker that launched Chrome hung for 5 min at teardown and `npm run test:e2e` failed.
  it('the web suites launch Playwright\'s own Chromium, never an installed Chrome channel', () => {
    expect(webConfig.use?.channel).toBeUndefined()
    for (const project of webConfig.projects ?? []) {
      expect(project.use?.channel, project.name).toBeUndefined()
      expect(project.use?.defaultBrowserType ?? 'chromium', project.name).toBe('chromium')
    }
  })

  // WebKit's trace screencast leaves window surfaces (IOSurfaces) held for 1–2 h after the browser
  // exits; with it on, the mobile suite climbed ~200 surfaces per test until the surface guard
  // stopped it (tests/support/surfaceGuard.ts).
  it('the mobile WebKit suite keeps traces without screencast screenshots', () => {
    expect(mobileConfig.use?.trace).toEqual({ mode: 'retain-on-failure', screenshots: false })
    for (const project of mobileConfig.projects ?? []) expect(project.use?.trace, project.name).toBeUndefined()
  })
})
