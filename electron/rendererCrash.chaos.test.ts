/**
 * A renderer crash reloads the window once (electron/windowCrashHandlers.ts) and is not a quit.
 * The saved note stays on disk, and main does not start the quit flush.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Page } from '@playwright/test'
import { chaosTestTimeout } from '../src/test/chaosTesting'
import { allowSocketDial } from '../src/test/socketGuard'
import { launchWithControlSocket, openListRow, realProfileWrites, removeTempRoot, testControl, type PoutineApp } from '../tests/electron/electronHarness'

const noteFile = join('note', 'note_demo_garden_ideas.md')
const typed = ' and rosemary86'

async function openGardenNote(page: Page) {
  await page.getByRole('button', { name: 'Notes', exact: true }).click({ timeout: 60_000 })
  await openListRow(page, 'Garden ideas')
  const editor = page.getByRole('region', { name: 'Garden ideas' }).getByRole('textbox', { name: 'Note body' })
  await expect.poll(async () => editor.textContent({ timeout: 2_000 }).catch((error: unknown) => `unreadable: ${error instanceof Error ? error.message : String(error)}`), { timeout: 20_000 }).toContain('Marigolds')
  return editor
}

async function pageWithNotes(app: PoutineApp): Promise<Page> {
  let found: Page | null = null
  await expect.poll(async () => {
    const pages = await app.openPages()
    for (const page of pages) {
      const visible = await page.getByRole('button', { name: 'Notes', exact: true }).isVisible({ timeout: 500 }).catch(() => false)
      if (!visible) continue
      found = page
      return true
    }
    return false
  }, { timeout: 30_000 }).toBe(true)
  if (!found) throw new Error('the window did not show Notes after the crash')
  return found
}

it('reloads a crashed renderer, keeps the saved note, and does not start a quit flush', async () => {
  allowSocketDial('127.0.0.1:*')
  allowSocketDial('localhost:*')
  allowSocketDial('[::1]:*')
  allowSocketDial('::1:*')
  // A vitest child inherits VITEST, and the app would then write main.log under the vitest temp dir.
  const { app, socket } = await launchWithControlSocket({ vault: 'seeded', env: { VITEST: '' } })
  const vault = app.vaultPath
  if (!vault) throw new Error('the crash test needs a vault')
  const notePath = join(vault, noteFile)
  const logPath = join(app.profileDir, 'logs', 'main.log')
  try {
    const editor = await openGardenNote(app.page)
    await editor.getByText('Marigolds').click({ timeout: 10_000 })
    await app.page.keyboard.press('End')
    await app.page.keyboard.type(typed)
    await expect.poll(() => readFileSync(notePath, 'utf8'), { timeout: 20_000 }).toContain('rosemary86')
    await testControl(socket, 'forcefullyCrashRenderer')
    await expect.poll(() => {
      try { return readFileSync(logPath, 'utf8') } catch { return '' }
    }, { timeout: 20_000 }).toContain('app.window_render_process_gone')
    const page = await pageWithNotes(app)
    const again = await openGardenNote(page)
    await expect.poll(async () => again.textContent({ timeout: 2_000 }).catch(() => ''), { timeout: 20_000 }).toContain('rosemary86')
    const log = readFileSync(logPath, 'utf8')
    expect(log).toContain('app.window_render_process_gone')
    expect(log).not.toContain('app.shutdown_start')
    expect(log).not.toContain('renderer-flush')
    const saved = readFileSync(notePath, 'utf8')
    expect(saved.startsWith('+++\n')).toBe(true)
    expect(saved).toContain('rosemary86')
    expect(saved).toContain('Marigolds')
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
}, chaosTestTimeout(240_000))
