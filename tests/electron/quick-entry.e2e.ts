import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './electronTest'
import { hardenedGitEnv } from '../../electron/gitCommand'
import { launchPoutine, removeTempRoot, type PoutineApp } from './electronHarness'
import { gitBin } from '../../scripts/lib/gitBin.mjs'

// Mac share and Quick Entry through the real app (docs/technical-guide.md "Mac Quick Entry And
// Share"). The app's temporary profile reads the share folder the test names
// (POUTINE_MAC_SHARE_INCOMING_DIR), never the real app group.

function shareFolder(root: string) {
  const dir = join(root, 'share-incoming')
  mkdirSync(dir, { recursive: true })
  return dir
}

function writeShare(dir: string, name: string, payload: Record<string, unknown>) {
  writeFileSync(join(dir, name), JSON.stringify(payload))
}

/**
 * The share folder: the shares still waiting, and what was moved to its `failed/` folder. Since
 * Failed shares are kept (W7b): every read of the queue makes `failed/`, so it is listed
 * on its own: a share that was opened must be neither waiting nor failed.
 */
function shareQueue(dir: string) {
  const failedDir = join(dir, 'failed')
  return {
    waiting: readdirSync(dir).filter((name) => name !== 'failed').sort(),
    failed: existsSync(failedDir) ? readdirSync(failedDir).sort() : [],
  }
}

function quickEntry(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Quick Entry' })
  return {
    dialog,
    text: dialog.getByRole('textbox', { name: 'Quick Entry text' }),
    save: dialog.getByRole('button', { name: 'Save', exact: true }),
    cancel: dialog.getByRole('button', { name: 'Cancel', exact: true }),
    project: dialog.getByRole('combobox', { name: 'Project' }),
  }
}

/**
 * `git status --porcelain` of the vault; null until it is a repository. Without the index lock
 * (`--no-optional-locks`): a status refreshing the index holds index.lock, and an app commit
 * that met it failed and left its files staged.
 */
function gitStatus(vault: string) {
  const status = spawnSync(gitBin, ['--no-optional-locks', 'status', '--porcelain'], { cwd: vault, encoding: 'utf8', env: hardenedGitEnv(process.env) })
  return status.status === 0 ? status.stdout.trim() : null
}

function notesContaining(vault: string, text: string) {
  const dir = join(vault, 'note')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => readFileSync(join(dir, name), 'utf8').includes(text))
}

test.describe('Mac share and Quick Entry', () => {
  let app: PoutineApp | null = null

  test.afterEach(async () => {
    if (app) {
      await app.close()
      removeTempRoot(app)
      app = null
    }
  })

  test('two shares open one after another, each file deleted only once saved or cancelled', async () => {
    const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
    const incoming = shareFolder(root)
    writeShare(incoming, '1000.1-AAAA.json', { text: 'First shared thing', url: 'https://example.com/one' })
    writeShare(incoming, '1000.2-BBBB.json', { html: '<p>Second <b>rich</b> share</p>' })
    app = await launchPoutine({ root, env: { POUTINE_MAC_SHARE_INCOMING_DIR: incoming } })
    const entry = quickEntry(app.page)

    await expect(entry.text).toHaveValue('First shared thing\n\nhttps://example.com/one')
    await expect(entry.dialog.getByText('1 more waiting')).toBeVisible()
    // To the end of the text: Ctrl+Down moves one paragraph on Linux and Windows.
    await entry.text.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
    await entry.text.pressSequentially(' edited')
    await entry.save.click()

    // Saved: the first share's file is gone and the second share opens (its HTML as text).
    await expect(entry.text).toHaveValue('Second rich share')
    await expect.poll(() => shareQueue(incoming)).toEqual({ waiting: ['1000.2-BBBB.json'], failed: [] })
    await expect.poll(() => notesContaining(app!.vaultPath!, 'First shared thing\n\nhttps://example.com/one edited').length).toBe(1)

    await entry.cancel.click()
    await expect(entry.dialog).toBeHidden()
    await expect.poll(() => shareQueue(incoming)).toEqual({ waiting: [], failed: [] })
  })

  test('a share not yet saved survives a quit and opens again on the next launch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
    const incoming = shareFolder(root)
    writeShare(incoming, '2000.1-CCCC.json', { text: 'Share before quitting' })
    app = await launchPoutine({ root, env: { POUTINE_MAC_SHARE_INCOMING_DIR: incoming } })
    const first = quickEntry(app.page)
    await expect(first.text).toHaveValue('Share before quitting')
    // Quit an app that has finished opening its vault: Save is enabled once the workspace is
    // ready, and the vault-open snapshot has committed. close() kills the app; killed mid-open it
    // left the repo write lock held, which the next launch waits out (15 s, the lock contract)
    // before its vault opens, so Save stayed disabled past the click's timeout.
    await expect(first.save).toBeEnabled()
    await expect.poll(() => gitStatus(app!.vaultPath!)).toBe('')
    await app.close()
    expect(shareQueue(incoming)).toEqual({ waiting: ['2000.1-CCCC.json'], failed: [] })

    app = await launchPoutine({ root, env: { POUTINE_MAC_SHARE_INCOMING_DIR: incoming } })
    const entry = quickEntry(app.page)
    await expect(entry.text).toHaveValue('Share before quitting')
    await entry.save.click()
    await expect(entry.dialog).toBeHidden()
    await expect.poll(() => shareQueue(incoming)).toEqual({ waiting: [], failed: [] })
  })

  test('a refused save leaves the dialog usable: the error shows, Save, Cancel and Escape work, and a retry saves', async () => {
    const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
    const incoming = shareFolder(root)
    writeShare(incoming, '3000.1-DDDD.json', { text: 'Retry after refusal' })
    writeShare(incoming, '3000.2-EEEE.json', { text: 'Escape after refusal' })
    app = await launchPoutine({ root, env: { POUTINE_MAC_SHARE_INCOMING_DIR: incoming } })
    const entry = quickEntry(app.page)
    await expect(entry.text).toHaveValue('Retry after refusal')

    // Project text that was never picked is refused (KIND-3).
    await entry.project.fill('No such project')
    await entry.save.click()
    await expect(entry.dialog.getByText('Pick a project from the list, or leave Project set to Inbox.')).toBeVisible()
    await expect(entry.save).toBeEnabled()
    await expect(entry.cancel).toBeEnabled()

    await entry.project.fill('')
    await entry.save.click()
    await expect(entry.text).toHaveValue('Escape after refusal')
    await expect.poll(() => notesContaining(app!.vaultPath!, 'Retry after refusal').length).toBe(1)

    await entry.project.fill('No such project')
    await entry.save.click()
    await expect(entry.dialog.getByText('Pick a project from the list, or leave Project set to Inbox.')).toBeVisible()
    await entry.text.press('Escape')
    await expect(entry.dialog).toBeHidden()
    await expect.poll(() => shareQueue(incoming)).toEqual({ waiting: [], failed: [] })
  })
})
