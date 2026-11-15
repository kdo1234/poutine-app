import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, mobileBridgeWrites, openMobileApp } from './mobileHarness'

// Idle no-write guard (mobile): with the fake bridge reporting every write back as a
// `local-native` vaultFilesChanged batch (what the vault write queue does on iOS), an idle app
// sends no vault writes over the bridge once startup has settled. The runtime diagnostics
// logger used to log each diagnostics-file change event as another diagnostic — an
// endless write→event→write loop that kept the iOS app from ever going idle.

const settleMs = 10_000
const idleWindowMs = 20_000

test('an idle app with a vault open sends no bridge writes once startup has settled', async ({ page }, testInfo) => {
  test.setTimeout(120_000 + settleMs + idleWindowMs)
  await installMobileNativeHarness(page, {
    deviceKind: testInfo.project.name === 'ipad' ? 'ipad' : 'iphone',
    seedDemoVault: true,
    nativeWriteEvents: true,
  })
  await openMobileApp(page)
  await page.waitForTimeout(settleMs)

  const before = (await mobileBridgeWrites(page)).length
  await page.waitForTimeout(idleWindowMs)
  const idleWrites = (await mobileBridgeWrites(page)).slice(before)

  const byPath = new Map<string, number>()
  for (const write of idleWrites) byPath.set(`${write.method} ${write.path}`, (byPath.get(`${write.method} ${write.path}`) ?? 0) + 1)
  expect(Object.fromEntries(byPath), `${idleWrites.length} bridge writes during ${idleWindowMs / 1000} s idle`).toEqual({})
})
