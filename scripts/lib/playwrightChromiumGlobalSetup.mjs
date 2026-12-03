// A Playwright `globalSetup` of the browser suite: fails with "run npx playwright install ..." when Chromium is missing.
import { assertBrowsers } from './playwrightBrowsers.mjs'

export default function setup() {
  assertBrowsers(['chromium'])
}
