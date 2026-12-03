import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { itOnOs } from '../../../src/test/skipPolicy'
import { linuxAutostartFile, linuxLoginSwitch, linuxQuitsWhenLastWindowCloses, linuxStaysUpWithNoWindow } from './resident'

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'poutine-resident-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  return home
}

function loginSwitch(home: string) {
  let open = false
  const app = {
    getLoginItemSettings: () => ({ openAtLogin: open }),
    setLoginItemSettings: (settings: { openAtLogin: boolean }) => { open = settings.openAtLogin },
  }
  const sw = linuxLoginSwitch(app, { home, execPath: "/opt/Pou'tine/poutine" })
  if (!sw) throw new Error('linuxLoginSwitch returned no switch')
  return { app, sw }
}

it('stays up after the last window', () => {
  expect(linuxStaysUpWithNoWindow()).toBe(true)
  expect(linuxQuitsWhenLastWindowCloses()).toBe(false)
})

it('writes the autostart entry in the given home and removes it when switched off', () => {
  const home = tempHome()
  const file = linuxAutostartFile(home)
  const { app, sw } = loginSwitch(home)

  sw.set(true)
  expect(sw.get()).toBe(true)
  expect(app.getLoginItemSettings()).toEqual({ openAtLogin: true })
  expect(readFileSync(file, 'utf8')).toContain("Exec='/opt/Pou'\\''tine/poutine'\n")
  app.setLoginItemSettings({ openAtLogin: false })
  expect(existsSync(file)).toBe(false)
  expect(sw.get()).toBe(false)
  // Switching off again with no entry is not an error.
  sw.set(false)
  expect(sw.get()).toBe(false)
})

itOnOs(['darwin', 'linux'], 'Windows has no POSIX permission bits')('creates the autostart folder owner-only', () => {
  const home = tempHome()
  loginSwitch(home).sw.set(true)
  expect(statSync(dirname(linuxAutostartFile(home))).mode & 0o777).toBe(0o700)
})

it('refuses to delete through a symlinked autostart folder', () => {
  const home = tempHome()
  const elsewhere = join(home, 'elsewhere')
  mkdirSync(elsewhere)
  writeFileSync(join(elsewhere, 'poutine.desktop'), '[Desktop Entry]\n')
  mkdirSync(join(home, '.config'))
  symlinkSync(elsewhere, join(home, '.config', 'autostart'))
  const { sw } = loginSwitch(home)

  expect(() => { sw.set(false) }).toThrow()
  expect(existsSync(join(elsewhere, 'poutine.desktop'))).toBe(true)
})
