import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { gitBin } from '../../scripts/lib/gitBin.mjs'
import { splitLines } from '../../scripts/lib/splitLines.mjs'
import { expect, test } from './electronTest'
import { launchPoutine, removeTempRoot, testControl, type PoutineApp } from './electronHarness'

// PORT-2: one Remote Sync journey through the real app and this system's real sync program, on
// macOS, Linux and Windows. The remote is a bare repository on this computer, so it needs no
// server and no network. Device A connects and pushes; device B opens it as a shared vault.

async function remoteSection(page: Page) {
  await page.getByRole('button', { name: 'Sync', exact: true }).click()
  const section = page.locator('.remote-sync-section')
  await section.scrollIntoViewIfNeeded()
  return section
}

const statusLine = async (page: Page) =>
  (await page.locator('.remote-sync-section .settings-status-message, .remote-sync-section [aria-live]').allInnerTexts()).join(' | ')

const notesIn = (vault: string) => readdirSync(join(vault, 'note')).filter((name) => name.endsWith('.md')).sort()

/** Lines main logged for a sync command this system refused: the interface offered something it cannot do. */
const refusedCommands = (app: PoutineApp) => [
  ...app.logs,
  // Regular files only: a profile also holds Electron's dangling lock links.
  ...readdirSync(app.root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.log'))
    .flatMap((entry) => splitLines(readFileSync(join(entry.parentPath, entry.name), 'utf8'))),
].filter((line) => line.includes('sync_command.unsupported'))

test('connect to a Git remote, then open it on a second device as a shared vault', async () => {
  const shared = mkdtempSync(join(tmpdir(), 'poutine-e2e-remote-'))
  const bare = join(shared, 'remote.git')
  const copies = join(shared, 'copies')
  mkdirSync(copies)
  execFileSync(gitBin, ['init', '--bare', '--initial-branch=main', bare], { stdio: 'ignore' })
  const bareHead = () => {
    try { return execFileSync(gitBin, ['--git-dir', bare, 'rev-parse', '--verify', '-q', 'main'], { encoding: 'utf8' }).trim() } catch { return '' }
  }
  const apps: PoutineApp[] = []
  try {
    const first = await launchPoutine({ vault: 'seeded' })
    apps.push(first)
    await test.step('connect pushes the vault', async () => {
      const section = await remoteSection(first.page)
      await section.getByLabel('Remote repository URL').fill(bare)
      await section.getByRole('button', { name: /^(Re)?[Cc]onnect$/u }).click()
      await expect.poll(bareHead, { timeout: 90_000 }).not.toBe('')
      await expect.poll(() => statusLine(first.page), { timeout: 90_000 }).toMatch(/Pushed to the remote|Already up to date/u)
    })

    await test.step('open shared vault copies it', async () => {
      const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-second-'))
      const socket = join(root, 'control.sock')
      const second = await launchPoutine({ vault: 'empty', root, env: { POUTINE_TEST_CONTROL_SOCKET: socket } })
      apps.push(second)
      await testControl(socket, 'native-dialog.answer-open', { path: copies })
      const section = await remoteSection(second.page)
      await section.getByLabel('Remote repository URL').fill(bare)
      await section.getByRole('button', { name: 'Open shared vault' }).click()
      await expect.poll(() => statusLine(second.page), { timeout: 120_000 }).toMatch(/Opened the shared vault|Could not open/u)
      expect(await statusLine(second.page)).toMatch(/Opened the shared vault/u)
      const made = readdirSync(copies).filter((name) => existsSync(join(copies, name, 'note')))
      expect(made).toHaveLength(1)
      expect(notesIn(join(copies, made[0]!))).toEqual(notesIn(first.vaultPath!))
    })

    for (const app of apps) expect(refusedCommands(app)).toEqual([])
  } finally {
    for (const app of apps) {
      await app.close()
      removeTempRoot(app)
    }
    rmSync(shared, { recursive: true, force: true })
  }
})
