import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp } from './mobileHarness'

// SEC-1 / SEC-2 / SEC-3: the iOS WebView runs the renderer CSP (src/domain/contentSecurityPolicy.ts)
// as two metas — the static one from vite.mobile.config.ts and the full policy with connect-src
// the app adds once settings are read — and the app still boots under it. WebKit, like the WKWebView.

test.beforeEach(async ({ page }, testInfo) => {
  await installMobileNativeHarness(page, { deviceKind: testInfo.project.name === 'ipad' ? 'ipad' : 'iphone', seedDemoVault: true })
  await openMobileApp(page)
})

test('the mobile app boots under both CSP metas', async ({ page }) => {
  const policies = await page.evaluate(() => [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')].map((meta) => meta.getAttribute('content') ?? ''))
  expect(policies).toHaveLength(2)
  expect(policies[0]).toMatch(/img-src 'self' capacitor:\/\/localhost data: blob:/u)
  expect(policies[1]).toMatch(/^default-src 'self' capacitor:\/\/localhost; /u)
  expect(policies[1]).toMatch(/connect-src 'self' capacitor:\/\/localhost data: blob: poutine-index: ws:\/\/127\.0\.0\.1:\*/u)
})

test('remote images and public hosts are refused', async ({ page }) => {
  const violations = await page.evaluate(async () => {
    const seen: string[] = []
    document.addEventListener('securitypolicyviolation', (event) => { seen.push(event.effectiveDirective || event.violatedDirective) })
    const image = document.createElement('img')
    image.src = 'https://tracker.example/beacon.png'
    document.body.appendChild(image)
    await fetch('https://tracker.example/collect').catch(() => undefined)
    for (let i = 0; i < 50 && seen.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    image.remove()
    return seen
  })
  expect(violations).toEqual(expect.arrayContaining(['img-src', 'connect-src']))
})

test('a blob: module worker (the iOS kernel worker bootstrap) inherits the CSP: no eval', async ({ page }) => {
  const outcome = await page.evaluate(async () => {
    const source = "let result; try { eval('1'); result = 'eval-allowed' } catch (error) { result = 'eval-blocked' } postMessage(result)"
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), { type: 'module' })
    try {
      return await new Promise<string>((resolve) => {
        worker.onmessage = (event) => resolve(String(event.data))
        worker.onerror = (event) => resolve(`error: ${event.message}`)
        setTimeout(() => resolve('timeout'), 10_000)
      })
    } finally {
      worker.terminate()
    }
  })
  expect(outcome).toBe('eval-blocked')
})
