// The Playwright browsers each system's suites use, and the one check and install for them.
// Chromium runs the browser suite everywhere; WebKit runs the mobile suite, on the systems config/test-platforms.json
// gives that suite "run" (the Mac). Electron suites use the Electron binary, not a Playwright browser.
// CLI: `node scripts/lib/playwrightBrowsers.mjs names|check`; a setup script runs `npx playwright install $(node scripts/lib/playwrightBrowsers.mjs names)`.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostPlatform } from '../../electron/platform/host.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The browsers a system's suites use: chromium always, webkit where the mobile suite runs. */
export function browsersForPlatform(platform = hostPlatform(), suites = readSuites()) {
  const mobile = suites.find((s) => s.id === 'mobile')
  return mobile && mobile[platform] === 'run' ? ['chromium', 'webkit'] : ['chromium']
}

function readSuites() {
  return JSON.parse(readFileSync(path.join(root, 'config', 'test-platforms.json'), 'utf8')).suites
}

export function installCommand(names) {
  return `npx playwright install ${names.join(' ')}`
}

/** The names in `names` whose build for the installed Playwright version is not on disk. */
export function missingBrowsers(names, playwright = createRequire(import.meta.url)('playwright-core')) {
  return names.filter((name) => !existsSync(playwright[name].executablePath()))
}

/** Throws a "run npx playwright install ..." message when a browser is missing, so a suite never times out on it. */
export function assertBrowsers(names, playwright) {
  const missing = missingBrowsers(names, playwright)
  if (missing.length > 0) throw new Error(`Playwright ${missing.join(' and ')} not installed for this version: run ${installCommand(names)}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const names = browsersForPlatform()
  if (process.argv[2] === 'names') {
    console.log(names.join(' '))
  } else if (process.argv[2] === 'check') {
    try { assertBrowsers(names) } catch (error) { console.error(error.message); process.exit(1) }
    console.log(`playwright browsers: ${names.join(', ')} installed`)
  } else {
    console.error('usage: playwrightBrowsers.mjs names|check'); process.exit(2)
  }
}
