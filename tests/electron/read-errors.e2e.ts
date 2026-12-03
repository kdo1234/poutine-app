import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { commitAsPeer, launchWithControlSocket, realProfileWrites, removeTempRoot, testControl as control } from './electronHarness'

// A file a sync made unreadable reaches the open window live (SE4, S21): the index service reads
// the synced path, fails, main sends a `vault-read-failed` notice event, and the window shows the notice. When
// the file is readable again the next batch clears it. The whole path, not each end on its own.

const unreadablePath = 'task/task_unreadable_synced.toml'

/** Stops, or allows again, reading `file`: mode bits on macOS and Linux; Windows has none, so its access list. */
function setReadable(file: string, readable: boolean) {
  if (process.platform !== 'win32') {
    chmodSync(file, readable ? 0o644 : 0o000)
    return
  }
  const user = process.env.USERNAME ?? ''
  const result = spawnSync('icacls', readable ? [file, '/remove:d', user] : [file, '/deny', `${user}:(RD)`], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`icacls: ${result.stderr || result.stdout}`)
}

test('a synced file the index cannot read shows its notice in the open window, and clears when readable', async () => {
  const { app, socket } = await launchWithControlSocket()
  const unreadable = () => join(app.vaultPath!, unreadablePath)
  try {
    const { page } = app
    const settingsFile = join(app.vaultPath!, 'settings', 'settings.yaml')
    await expect.poll(() => existsSync(settingsFile) ? /^vaultId: (vault_\S+)$/mu.exec(readFileSync(settingsFile, 'utf8'))?.[1] ?? '' : '', { timeout: 30_000 }).toMatch(/^vault_/u)
    await expect.poll(async () => {
      await control(socket, 'index-service.idle').catch(() => null)
      const stats = await control<{ vaultStates: Record<string, string> }>(socket, 'index-service.stats').catch(() => null)
      return Object.values(stats?.vaultStates ?? {}).join(',')
    }, { timeout: 30_000 }).toBe('open')

    writeFileSync(unreadable(), [
      'format = "poutine.task.v1"',
      'id = "task_unreadable_synced"',
      'createdAt = 2026-09-20T09:00:00.000Z',
      'updatedAt = 2026-09-20T09:00:00.000Z',
      'pinned = false',
      'archived = false',
      'name = "Synced and unreadable"',
      'sequence = 0',
      'status = "open"',
      'assignees = []',
      'urgent = false',
      'sourceQuoteText = ""',
      'recurrence = ""',
      '',
    ].join('\n'))
    await commitAsPeer(app.vaultPath!, [unreadablePath])
    setReadable(unreadable(), false)
    // The IPC itself: the window hears the index service's event (the notice alone could also come from the window's own refresh).
    await page.evaluate(() => {
      const heard: Array<{ op: string; subject?: { path?: string } }> = []
      ;(window as unknown as { __readErrorEvents: typeof heard }).__readErrorEvents = heard
      ;(window as unknown as { poutine: { onNotice: (callback: (event: { op: string; subject?: { path?: string } }) => void) => unknown } }).poutine.onNotice((event) => { heard.push(event) })
    })
    const heardPaths = () => page.evaluate(() => (window as unknown as { __readErrorEvents: Array<{ op: string; subject?: { path?: string } }> }).__readErrorEvents.filter((event) => event.op === 'raise').map((event) => event.subject?.path))
    const syncComplete = () => control(socket, 'lan-helper.line', { event: { kind: 'sync_complete', status: 'complete', repoPath: app.vaultPath!, changedPaths: [{ path: unreadablePath, status: 'A' }] } })
    await syncComplete()

    await expect.poll(heardPaths, { timeout: 30_000 }).toContain(unreadablePath)
    const notice = page.getByText(`Couldn't read task_unreadable_synced.toml`).first()
    await expect(notice).toBeVisible({ timeout: 30_000 })

    setReadable(unreadable(), true)
    await syncComplete()
    await expect(notice).toHaveCount(0, { timeout: 30_000 })
  } finally {
    if (existsSync(unreadable())) setReadable(unreadable(), true)
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
