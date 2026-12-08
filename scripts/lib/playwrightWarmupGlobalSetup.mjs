// A Playwright `globalSetup` of the browser suite: loads the app once before any test. Vite compiles it on
// the first request, which on a cold cache takes longer than a test's 30 s timeout (seen on Windows).
import { chromium } from '@playwright/test'

export default async function setup(config) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(config.projects[0].use.baseURL, { timeout: 240_000 })
  } finally {
    await browser.close()
  }
}
