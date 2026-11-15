import { expect, test } from './electronTest'
import { isProcessAlive } from './appRegistry'
import { launchPoutine, launchWithControlSocket, realProfileWrites, removeTempRoot, testControl } from './electronHarness'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { findVaultFile } from './vaultFiles'

// Quitting (Cmd-Q, the Dock/menu-bar Quit, logout, SIGTERM) must end the app. The
// renderer's beforeunload listener cancels every unload (it flushes unsaved data), and
// Electron treats that as "don't close" — so every quit stopped after main's flush with
// the window still open and the app running. The harness's close() SIGKILLs after 5 s,
// which hid it from every other spec.
async function typeAndQuit(app: Awaited<ReturnType<typeof launchPoutine>>, name: string, withinMs: number, duringQuit?: () => Promise<void>, kind: 'task' | 'project' = 'task') {
  const { page } = app
  // Electron shows no beforeunload dialog; keep Playwright from trying to answer one.
  page.on('dialog', (dialog) => { void dialog.dismiss().catch(() => {}) })
  await page.getByRole('button', { name: `Create ${kind} from sidebar` }).click()
  // Typed and not yet saved: the shutdown's renderer flush is what writes it.
  await page.getByRole('region', { name: `New ${kind}` }).getByRole('textbox', { name: 'Name' }).fill(name)
  const sentAt = Date.now()
  process.kill(app.pid, 'SIGTERM')
  await duringQuit?.()
  await expect.poll(() => isProcessAlive(app.pid), { message: 'the app is still running after a quit', timeout: withinMs, intervals: [100] }).toBe(false)
  return Date.now() - sentAt
}

test('quitting ends the app within seconds and keeps what was just typed', async () => {
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    await typeAndQuit(app, 'Typed right before quitting', 5_000)
    expect(findVaultFile(app.vaultPath!, 'task', /^name = "Typed right before quitting"$/mu)).toBeTruthy()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// QUIT-HANG: Chromium's own teardown after the quit event once waited for good on a Keychain
// read no one answered (a dev:temp app ignored SIGTERM for minutes). The seam blocks that
// teardown for a minute; the exit watchdog ends the app 3 s in, with the write on disk.
test('a teardown that never ends is cut off after the flush, with the write on disk', async () => {
  const app = await launchPoutine({ vault: 'seeded', env: { POUTINE_TEST_QUIT_HANG_MS: '60000' } })
  try {
    const elapsedMs = await typeAndQuit(app, 'Typed before a stuck teardown', 10_000)
    expect(elapsedMs).toBeGreaterThanOrEqual(2_500)
    expect(findVaultFile(app.vaultPath!, 'task', /^name = "Typed before a stuck teardown"$/mu)).toBeTruthy()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// The 12 s deadline never cuts a vault write: every task write here takes 13 s (a slow disk),
// so the renderer flush times out and the shutdown waits for the queued write, then quits.
test('a vault write slowed past the shutdown deadline is still on disk, whole, after the quit', async () => {
  const app = await launchPoutine({ vault: 'seeded', env: { POUTINE_TEST_SLOW_VAULT_WRITE: '13000:task/' } })
  try {
    const elapsedMs = await typeAndQuit(app, 'Typed before a slow disk', 90_000)
    expect(elapsedMs).toBeGreaterThanOrEqual(12_000)
    const saved = findVaultFile(app.vaultPath!, 'task', /^name = "Typed before a slow disk"$/mu)
    expect(saved).toBeTruthy()
    expect(saved!.text.endsWith('\n')).toBe(true)
    // No torn temp file is left behind (electron/vaultDurableWrite.ts writes temp, then renames).
    const tmp = join(app.vaultPath!, '.poutine', 'tmp')
    expect(existsSync(tmp) ? readdirSync(tmp) : []).toEqual([])
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// E12: the card moved every kind's save behind bindAppHooks (tracked by hook key); a project goes through the project panel's own
// route (saveProjectRecord), not the task path above. Its write takes 13 s, past the 12 s deadline.
test('a project write slowed past the shutdown deadline is still on disk after the quit', async () => {
  // A fresh vault has no Inbox project, and the boot creates it under project/ and holds the workspace (so the sidebar's create
  // buttons) disabled until that write lands: with the slow disk armed from the start, boot took 13 s and the click timed out
  // at 15 s under load. A first plain launch makes the Inbox; the slow disk is armed on the second.
  const first = await launchPoutine({ vault: 'seeded' })
  await expect(first.page.getByRole('button', { name: 'Create project from sidebar' })).toBeEnabled({ timeout: 60_000 })
  await first.close()
  const app = await launchPoutine({ vault: 'seeded', root: first.root, env: { POUTINE_TEST_SLOW_VAULT_WRITE: '13000:project/' } })
  try {
    // Booted with its Inbox: the create button is enabled well before the slow write, not after it.
    await expect(app.page.getByRole('button', { name: 'Create project from sidebar' })).toBeEnabled({ timeout: 10_000 })
    const elapsedMs = await typeAndQuit(app, 'Project typed before a slow disk', 90_000, undefined, 'project')
    expect(elapsedMs).toBeGreaterThanOrEqual(12_000)
    expect(findVaultFile(app.vaultPath!, 'project', /^name = "Project typed before a slow disk"$/mu)).toBeTruthy()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// QUIT-INPUT: the quit's renderer flush is the window's last save, so text typed after it
// started was never written. Edits now stop when that flush starts (src/app/quitInputLock.ts):
// a slow disk keeps the window open while the user types, and the editor visibly refuses it.
test('text typed while the app quits is refused on screen, and what was typed before is on disk', async () => {
  const { app, socket } = await launchWithControlSocket({ env: { POUTINE_TEST_SLOW_VAULT_WRITE: '6000:task/' } })
  const before = 'Typed before the quit'
  try {
    await typeAndQuit(app, before, 60_000, async () => {
      const { page } = app
      await expect(page.getByRole('status', { name: 'Quitting…' })).toBeVisible({ timeout: 5_000 })
      // The inert app has left the accessibility tree, so the field is read from the DOM.
      const typedFields = () => page.evaluate((text) => [...document.querySelectorAll('input, textarea')]
        .map((field) => (field as HTMLInputElement).value)
        .filter((value) => value.includes(text)), before)
      await page.keyboard.type(' and during it')
      // Clicking back into the editor lands on the quit screen; the keys go nowhere.
      const box = await page.evaluate((text) => {
        const field = [...document.querySelectorAll('input')].find((input) => input.value === text)
        const rect = field?.getBoundingClientRect()
        return rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null
      }, before)
      expect(box).toBeTruthy()
      await page.mouse.click(box!.x, box!.y)
      await page.keyboard.type(' and after a click')
      expect(await typedFields()).toEqual([before])
      await expect(page.getByRole('status', { name: 'Quitting…' })).toBeVisible()
      // A window opened now would miss the quit flush: the quit never turns back, so none opens.
      await testControl(socket, 'renderer.command', { id: 'file.newWindow' })
      await expect.poll(() => app.logs.some((line) => line.includes('app.window_open_refused')), { message: 'main refused the window the quit would have missed', timeout: 10_000 }).toBe(true)
      expect(await testControl<number>(socket, 'windows.count')).toBe(1)
    })
    expect(findVaultFile(app.vaultPath!, 'task', new RegExp(`^name = "${before}"$`, 'mu'))).toBeTruthy()
    expect(findVaultFile(app.vaultPath!, 'task', /during it|after a click/u)).toBeFalsy()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// QUIT-INPUT: a document that starts during the quit (here a reload; a window still loading is
// the same case) never got main's quit flush request. Preload asks main at startup and the page
// locks when its flush listener mounts (src/platform/unsavedFlushBridge.ts).
test('a page that loads during the quit locks its editors too', async () => {
  const app = await launchPoutine({ vault: 'seeded', env: { POUTINE_TEST_SLOW_VAULT_WRITE: '6000:task/' } })
  const before = 'Typed before a reload during the quit'
  try {
    await typeAndQuit(app, before, 60_000, async () => {
      const { page } = app
      await expect(page.getByRole('status', { name: 'Quitting…' })).toBeVisible({ timeout: 5_000 })
      await page.reload()
      await expect(page.getByRole('status', { name: 'Quitting…' })).toBeVisible({ timeout: 8_000 })
      // The app under the screen is inert: no field takes focus, so no key reaches one.
      const focusable = await page.evaluate(() => {
        const fields = [...document.querySelectorAll<HTMLElement>('input, textarea, [contenteditable="true"]')]
        for (const field of fields) field.focus()
        return { fields: fields.length, focused: fields.includes(document.activeElement as HTMLElement), inert: document.getElementById('root')?.inert === true }
      })
      expect(focusable).toEqual({ fields: expect.any(Number), focused: false, inert: true })
    })
    expect(findVaultFile(app.vaultPath!, 'task', new RegExp(`^name = "${before}"$`, 'mu'))).toBeTruthy()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
