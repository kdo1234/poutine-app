import type { test as playwrightTest } from '@playwright/test'

/**
 * Inside a Playwright test or describe: it runs on the named systems only (config/test-platforms.json).
 * The Vitest twin is describeOnOs/itOnOs in src/test/skipPolicy.ts.
 */
export function onlyOnOs(test: typeof playwrightTest, systems: readonly ('darwin' | 'linux' | 'win32')[], why: string): void {
  test.skip(!(systems as readonly string[]).includes(process.platform), `[not on ${process.platform}] ${why}`)
}
