import { onlyOnOs } from '../support/onOs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from '@playwright/test'
import { expect, test } from './electronTest'
import { killAppNow, registerApp, unregisterApp } from './appRegistry'
import { appEnv, electronBinary, hermeticSettings, repoRoot } from './electronHarness'
import { whileLaunchingOwnApp } from '../support/socketGuard'
import { seedDemoVault } from '../../scripts/lib/demoVault.mjs'

// A file dropped on the Dock icon (L1991): macOS tells the main process with `open-file`. The
// test emits that event on the real app, as Playwright's electronApp.evaluate allows, because
// `open -a` could hand the file to the owner's running app. The path is open-file ->
// dockDropCommands -> quickEntry.open with source dock (electron/dockFileDrop.ts).

test.describe('Dock-icon file drop', () => {
  onlyOnOs(test, ['darwin'], 'open-file is a macOS event')

  test('an open-file event opens Quick Entry with the dropped file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
    const fakeHome = join(root, 'home')
    const profileDir = join(root, 'profile')
    const vaultPath = join(root, 'vault')
    mkdirSync(fakeHome, { recursive: true })
    mkdirSync(join(profileDir, 'userData'), { recursive: true })
    mkdirSync(vaultPath, { recursive: true })
    seedDemoVault(vaultPath)
    writeFileSync(join(profileDir, 'userData', 'settings.json'), `${JSON.stringify(hermeticSettings, null, 2)}\n`)
    const dropped = join(root, 'Dropped on the Dock.txt')
    writeFileSync(dropped, 'dropped on the dock icon')

    // Playwright adds its own debugging switches, so the harness's port variable is left out.
    const env = { ...appEnv({ root, fakeHome, profileDir, vaultPath }) } as Record<string, string>
    delete env.POUTINE_REMOTE_DEBUG_PORT
    const electronApp = await whileLaunchingOwnApp(() => electron.launch({ executablePath: electronBinary(), args: ['.', '--use-mock-keychain'], cwd: repoRoot, env }))
    const pid = electronApp.process().pid ?? 0
    if (pid) registerApp({ pid, root, testTitle: 'dock-drop' })
    const dialogs: string[] = []
    try {
      // Any page dialog is recorded and asserted absent below; the drop path must raise none.
      electronApp.context().on('dialog', (dialog) => {
        dialogs.push(`${dialog.type()}: ${dialog.message()}`)
        void dialog.dismiss().catch(() => {})
      })
      const page = await electronApp.firstWindow()
      await expect(page.getByRole('button', { name: 'Settings' }).first()).toBeVisible({ timeout: 60_000 })
      await electronApp.evaluate(({ app }, path) => { app.emit('open-file', { preventDefault() {} }, path) }, dropped)

      const dialog = page.getByRole('dialog', { name: 'Quick Entry' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('list', { name: 'Shared files' }).getByRole('listitem')).toHaveText(['Dropped on the Dock.txt'])
      await expect(dialog.getByText('These files are saved as sources. The text is an optional note.')).toBeVisible()
      expect(dialogs).toEqual([])
    } finally {
      if (pid) {
        killAppNow(pid)
        unregisterApp(pid)
      }
      rmSync(root, { recursive: true, force: true })
    }
  })
})
