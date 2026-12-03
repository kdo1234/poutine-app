import { onlyOnOs } from '../support/onOs'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'

// L2 "Syncing while devices sleep": the Settings section, and the stay-awake opt-in
// persisting device-locally across a relaunch. The assertion it takes is held by the
// test app's own process and released when it quits; no power setting is changed. No
// push key is imported, so nothing is ever sent to Apple.
test('Settings → Syncing While Devices Sleep keeps the stay-awake opt-in across a relaunch', async () => {
  onlyOnOs(test, ['darwin'], 'sleepProxy is off on this system (shared/poutine-rules/rules/capabilities)')
  let app = await launchPoutine({ vault: 'seeded' })
  // stayAwakeOnPower is an app setting (settings/sync.settings.toml), written by main to
  // userData/settings.json. There is no separate lan-background-sync file.
  const configPath = join(app.profileDir, 'userData', 'settings.json')
  try {
    await app.page.getByRole('button', { name: 'Settings', exact: true }).click()
    const section = app.page.getByRole('region', { name: 'Syncing while devices sleep' })
    await section.scrollIntoViewIfNeeded()
    await expect(section.getByRole('heading', { name: 'Syncing While Devices Sleep' })).toBeVisible()
    // A throwaway profile never offers to change the owner's login items.
    await expect(section.getByRole('checkbox', { name: /Open Poutine at login/ })).toHaveCount(0)
    await expect(section.getByText('No iPhone or iPad has shared a push token yet', { exact: false })).toBeVisible()
    await expect(section.getByText('Not checked yet.')).toBeVisible()

    const stayAwake = section.getByRole('checkbox', { name: /Stay awake on power/ })
    await expect(stayAwake).not.toBeChecked()
    await stayAwake.check()
    await expect(stayAwake).toBeChecked()
    await expect.poll(() => existsSync(configPath) && JSON.parse(readFileSync(configPath, 'utf8')).stayAwakeOnPower).toBe(true)
  } finally {
    await app.close()
  }

  app = await launchPoutine({ vault: 'seeded', root: app.root })
  try {
    await app.page.getByRole('button', { name: 'Settings', exact: true }).click()
    const section = app.page.getByRole('region', { name: 'Syncing while devices sleep' })
    await section.scrollIntoViewIfNeeded()
    const stayAwake = section.getByRole('checkbox', { name: /Stay awake on power/ })
    await expect(stayAwake).toBeChecked()
    await stayAwake.uncheck()
    await expect.poll(() => JSON.parse(readFileSync(configPath, 'utf8')).stayAwakeOnPower).toBe(false)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
