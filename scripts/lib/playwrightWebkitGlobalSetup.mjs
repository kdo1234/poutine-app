// A Playwright `globalSetup` of the mobile suite: fails with "run npx playwright install ..." when WebKit is missing.
import { assertBrowsers } from './playwrightBrowsers.mjs'

export default function setup() {
  assertBrowsers(['webkit'])
}
