#!/usr/bin/env node
// Drive a running desktop app (started with `npm run dev:temp`) over the DevTools protocol.
//   node scripts/cdp-run.mjs steps.mjs [--port 9333] [--shots DIR]
// steps.mjs default-exports: async (page, { shot }) => { ... }  where page is a Playwright Page
// and shot(name) saves DIR/<name>.png.
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const stepsPath = args.find((arg) => !arg.startsWith('--') && arg !== flag('--port') && arg !== flag('--shots'))
if (!stepsPath) {
  console.error('usage: node scripts/cdp-run.mjs <steps.mjs> [--port 9333] [--shots DIR]')
  process.exit(2)
}
const port = flag('--port') ?? process.env.POUTINE_REMOTE_DEBUG_PORT ?? '9333'
const shotsDir = resolve(flag('--shots') ?? 'test-results/cdp-shots')
mkdirSync(shotsDir, { recursive: true })

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
const page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => candidate.url().includes('index.html'))
if (!page) {
  console.error('No Poutine window found on the DevTools port.')
  process.exit(1)
}
// Playwright emulates a light color scheme on a page it attaches to; the app follows the Mac's real
// appearance, so turn that off (else every run flips a dark app to light and back).
await page.emulateMedia({ colorScheme: null })
page.setDefaultTimeout(10_000)
const steps = (await import(pathToFileURL(resolve(stepsPath)).href)).default
try {
  await steps(page, { shot: (name) => page.screenshot({ path: resolve(shotsDir, `${name}.png`) }) })
} finally {
  // best-effort: closing the browser on the way out
  await browser.close().catch(() => {})
}
