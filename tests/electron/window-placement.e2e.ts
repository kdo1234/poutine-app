import { onlyOnOs } from '../support/onOs'
import { execFileSync } from 'node:child_process'
import { expect, test } from './electronTest'
import { launchPoutine } from './electronHarness'

// Automated runs must not cover the owner's main screen: with more than one display,
// the harness (POUTINE_WINDOW_DISPLAY=secondary) puts the window on a non-primary one.
test('test windows open on a secondary display when one exists', async () => {
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const placement = await app.page.evaluate(() => ({
      extended: (window.screen as Screen & { isExtended?: boolean }).isExtended ?? false,
      left: (window.screen as Screen & { availLeft?: number }).availLeft ?? 0,
      top: (window.screen as Screen & { availTop?: number }).availTop ?? 0,
      x: window.screenX,
    }))
    test.skip(!placement.extended, 'only one display attached')
    // The primary display's origin is (0, 0); any other display has a non-zero origin.
    expect(placement.left !== 0 || placement.top > 100).toBe(true)
  } finally {
    await app.close()
  }
})

// A test window must never take keyboard focus from the app the owner is typing in: a key
// typed elsewhere once landed in a test's editor (a stray "e" in a checklist item).
test('test windows do not activate the app or take keyboard focus', async () => {
  onlyOnOs(test, ['darwin'], 'uses lsappinfo')
  test.skip(screenIsLocked(), 'the screen is locked: loginwindow stays in front whatever the app does')
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    await app.page.getByRole('button', { name: 'Notes', exact: true }).waitFor()
    await app.page.waitForTimeout(1_000)
    expect(frontmostAppPid()).not.toBe(app.pid)
  } finally {
    await app.close()
  }
})

function frontmostAppPid(): number {
  const asn = execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8' }).trim()
  const info = execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'pid', asn], { encoding: 'utf8' })
  return Number(/"pid"=(\d+)/u.exec(info)?.[1] ?? 0)
}

function screenIsLocked(): boolean {
  try {
    return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/u.test(execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'], { encoding: 'utf8' }))
  } catch {
    return false
  }
}
