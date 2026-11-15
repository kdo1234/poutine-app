import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { runGit } from '../../electron/commandRunner'
import { expect, test } from './electronTest'
import { commitAsPeer, deviceIndexRows, launchWithControlSocket, openListRow, realProfileWrites, removeTempRoot, testControl as control } from './electronHarness'
import { at } from '../../src/test/at';

// The device index service (electron/indexService/, READ-6) is the desktop's only index: one
// utility process indexes every vault into userData/index-v<N>.sqlite, told by main what
// changed — never by a window, and no window indexes anything. Two windows on one vault: an
// edit in one is indexed by the service exactly once (one queue change, one batch, one
// broadcast — not once per window), and the other window's list shows it without a reload
// (the broadcast invalidates its read-model cache). Then every window closes and a LAN sync
// completes: the service indexes what the helper reported, with no window open. A window
// opened afterwards indexes nothing at all and shows the synced task.

type IndexStats = {
  file: string
  writeBatches: number
  indexedByVault: Record<string, number>
  vaults: Array<{ vaultId: string; root: string }>
  indexedPaths: Record<string, Record<string, number>>
  commitReadPaths: Record<string, Record<string, number>>
  forwardedPaths: Record<string, Record<string, number>>
  vaultStates: Record<string, string>
  broadcasts: number
  rebuilds: number
}
type ChangedEvent = { vaultId: string; indexVersion: number; changed: Array<{ kind: string; id: string }> }

/** A read through this window's MessagePort into the service (the Phase 3B transport). */
async function readThroughPort(page: Page, op: string, args: unknown, scope: string) {
  return await page.evaluate(async ({ op: readOp, args: readArgs, scope: readScope }) => {
    const port = await new Promise<MessagePort>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        if ((event.data as { type?: string } | null)?.type !== 'poutine:index-service-port' || event.source !== window) return
        window.removeEventListener('message', onMessage)
        const [port] = event.ports
        if (!port) throw new Error('poutine:index-service-port carried no port')
        resolve(port)
      }
      window.addEventListener('message', onMessage)
      void (window as unknown as { poutine: { connectIndexService: () => Promise<unknown> } }).poutine.connectIndexService()
    })
    return await new Promise<unknown>((resolve) => {
      port.onmessage = (event) => {
        const message = event.data as { type: string; id: number }
        if (message.type === 'result' && message.id === 1) {
          port.close()
          resolve(message)
        }
      }
      port.postMessage({ type: 'read', id: 1, op: readOp, args: readArgs, scope: readScope })
    })
  }, { op, args, scope }) as { ok: boolean; value?: { rows: Array<{ id: string; title: string }> | { columns: string[]; rows: unknown[][] } }; error?: unknown }
}

test('the index service indexes each edit once for two windows, and a sync with no window open', async () => {
  const { app, socket } = await launchWithControlSocket()
  try {
    const { page } = app
    // The window stamps the seeded vault with its durable id; the service opens the vault under
    // it (lazily, after the window's boot), retiring the path-derived id it may have seen first.
    const settingsFile = join(app.vaultPath!, 'settings', 'settings.yaml')
    const stampedId = () => existsSync(settingsFile) ? /^vaultId: (\S+)$/mu.exec(readFileSync(settingsFile, 'utf8'))?.[1] ?? '' : ''
    await expect.poll(stampedId, { timeout: 30_000 }).toMatch(/^vault_/u)
    await expect.poll(async () => {
      await control(socket, 'index-service.idle').catch(() => null)
      const stats = await control<IndexStats>(socket, 'index-service.stats').catch(() => null)
      return stats ? `${stats.vaults.map((vault) => vault.vaultId).join(',')} ${Object.values(stats.vaultStates).join(',')}` : 'none'
    }, { timeout: 30_000 }).toBe(`${stampedId()} open`)
    const opened = await control<IndexStats>(socket, 'index-service.stats')
    expect(opened.file.startsWith(join(app.profileDir, 'userData', 'index-v'))).toBe(true)
    expect(opened.file).toMatch(/index-v\d+\.sqlite$/u)
    const { vaultId, root: vaultRoot } = at(opened.vaults, 0)
    // A first launch is one full build: the stamp re-keys the path-derived id's rows, if the
    // service indexed the vault under it first, instead of building the vault again.
    expect(opened.rebuilds).toBe(1)

    // A second window on the same vault.
    const second = page.context().waitForEvent('page')
    await page.evaluate(() => (window as unknown as { poutine: { newWindow: () => Promise<unknown> } }).poutine.newWindow())
    const otherWindow = await second
    await otherWindow.waitForLoadState('domcontentloaded')
    await expect.poll(() => control<number>(socket, 'windows.count')).toBe(2)
    await otherWindow.getByRole('button', { name: 'Notes', exact: true }).waitFor({ timeout: 30_000 })
    // The other window's notes list, searching for a word no note has yet.
    await otherWindow.getByRole('button', { name: 'Notes', exact: true }).click()
    const otherSearch = otherWindow.getByRole('searchbox', { name: 'Search notes' }).first()
    await otherSearch.fill('zinnialantern')
    const otherList = otherWindow.getByRole('region', { name: 'Notes' }).first()
    await expect(otherList.getByRole('button', { name: /^Garden ideas/u })).toHaveCount(0)

    // Edit a note in the first window (the vault-open rebuild's broadcast named every object).
    const changesBeforeEdit = (await control<ChangedEvent[]>(socket, 'index-service.changes')).length
    // The other window counts the queue's change events for the note (one per queue write).
    await otherWindow.evaluate((path) => {
      const counter = { changes: 0 }
      ;(window as unknown as { __indexServiceE2e: typeof counter }).__indexServiceE2e = counter
      ;(window as unknown as { poutine: { onVaultChanged: (callback: (root: string, change?: unknown) => void) => unknown } }).poutine.onVaultChanged((_root, change) => {
        for (const entry of Array.isArray(change) ? change : change ? [change] : []) {
          if ((entry as { relativePath?: string }).relativePath === path) counter.changes += 1
        }
      })
    }, 'note/note_demo_garden_ideas.md')
    const notePath = 'note/note_demo_garden_ideas.md'
    const headBeforeEdit = (await runGit(app.vaultPath!, ['rev-parse', 'HEAD'])).stdout.trim()
    await control(socket, 'index-service.idle')
    const commitReadsBefore = (await control<IndexStats>(socket, 'index-service.stats')).commitReadPaths[vaultId]?.[notePath] ?? 0
    await page.getByRole('button', { name: 'Notes', exact: true }).click()
    await openListRow(page, 'Garden ideas')
    const editor = page.getByRole('region', { name: 'Garden ideas' }).getByRole('textbox', { name: 'Note body' })
    await expect(editor).toContainText('Marigolds')
    await editor.getByText('Marigolds').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' zinnialantern')
    await expect.poll(() => readFileSync(join(app.vaultPath!, notePath), 'utf8').includes('zinnialantern'), { timeout: 20_000 }).toBe(true)
    await expect.poll(async () => {
      await control(socket, 'index-service.idle')
      return (await control<IndexStats>(socket, 'index-service.stats')).indexedPaths[vaultId]?.[notePath] ?? 0
    }, { timeout: 20_000 }).toBeGreaterThan(0)
    // Let any trailing autosave land, then compare: every queue change of the file was one
    // batch, indexed once — two windows did not make it twice.
    await page.waitForTimeout(1_500)
    // The auto commit has recorded the note, and the index holds that commit, before the counts.
    await expect.poll(async () => {
      await control(socket, 'index-service.idle')
      const head = (await runGit(app.vaultPath!, ['rev-parse', 'HEAD'])).stdout.trim()
      const rows = deviceIndexRows(app, "select value from index_state where vault_id = ? and key = 'indexedCommit'", [vaultId])
      const indexed = rows?.[0] ? String(rows[0].value) : ''
      const commits = Number((await runGit(app.vaultPath!, ['rev-list', '--count', `${headBeforeEdit}..HEAD`, '--', notePath])).stdout.trim())
      return indexed === head && head !== headBeforeEdit && commits > 0
    }, { timeout: 20_000 }).toBe(true)
    await control(socket, 'index-service.idle')
    const edited = await control<IndexStats>(socket, 'index-service.stats')
    const forwarded = edited.forwardedPaths[vaultId]?.[notePath] ?? 0
    const queueChanges = await otherWindow.evaluate(() => (window as unknown as { __indexServiceE2e: { changes: number } }).__indexServiceE2e.changes)
    expect(forwarded).toBeGreaterThan(0)
    // Once per queue change (coalesced within a turn), never once per window.
    expect(forwarded).toBeLessThanOrEqual(queueChanges)
    // STORE-11, READ-6: a file a batch already read is not re-read on commit. The queue batch
    // is the one read of the note, so the commit that records it adds no commit read.
    // commitReads <= noteCommits would still pass if that re-read came back.
    const noteCommits = Number((await runGit(app.vaultPath!, ['rev-list', '--count', `${headBeforeEdit}..HEAD`, '--', notePath])).stdout.trim())
    const commitReads = edited.commitReadPaths[vaultId]?.[notePath] ?? 0
    expect(noteCommits).toBeGreaterThan(0)
    expect(commitReads).toBe(commitReadsBefore)
    expect((edited.indexedPaths[vaultId]?.[notePath] ?? 0) - commitReads).toBe(forwarded)
    const changes = (await control<ChangedEvent[]>(socket, 'index-service.changes')).slice(changesBeforeEdit)
    const noteBroadcasts = changes.filter((event) => event.changed.some((object) => object.id === 'note_demo_garden_ideas'))
    expect(noteBroadcasts.length).toBeGreaterThan(0)
    expect(noteBroadcasts.length).toBeLessThanOrEqual(forwarded)

    // The other window's list shows the edit: the service's broadcast invalidated its cache.
    await expect(otherList.getByRole('button', { name: /^Garden ideas/u }).first()).toBeVisible({ timeout: 20_000 })

    // The other window reads the edit back through its MessagePort into the service.
    const read = await readThroughPort(otherWindow, 'listRows', { input: { kind: 'note', search: 'zinnialantern', page: { limit: 10, offset: 0 } } }, vaultId)
    expect(read.ok).toBe(true)
    expect(JSON.stringify(read.value)).toContain('note_demo_garden_ideas')

    // Every window closes; the app keeps running (macOS) and the helper completes a sync.
    await control(socket, 'windows.closeAll')
    await expect.poll(() => control<number>(socket, 'windows.count'), { timeout: 20_000 }).toBe(0)
    const peerPath = 'task/task_peer_synced.toml'
    writeFileSync(join(vaultRoot, peerPath), [
      'format = "poutine.task.v1"',
      'id = "task_peer_synced"',
      'createdAt = 2026-09-20T09:00:00.000Z',
      'updatedAt = 2026-09-20T09:00:00.000Z',
      'pinned = false',
      'archived = false',
      'name = "Synced from a peer with no window open"',
      'sequence = 0',
      'status = "open"',
      'assignees = []',
      'urgent = false',
      'sourceQuoteText = ""',
      'recurrence = ""',
      '',
    ].join('\n'))
    const changesBeforeSync = (await control<ChangedEvent[]>(socket, 'index-service.changes')).length
    await commitAsPeer(vaultRoot, [peerPath])
    // The helper's stdout line, through main's own parser.
    await control(socket, 'lan-helper.line', { event: { kind: 'sync_complete', status: 'complete', repoPath: vaultRoot, changedPaths: [{ path: peerPath, status: 'A' }] } })
    await expect.poll(async () => {
      await control(socket, 'index-service.idle')
      return (await control<IndexStats>(socket, 'index-service.stats')).indexedPaths[vaultId]?.[peerPath] ?? 0
    }, { timeout: 20_000 }).toBe(1)
    const synced = (await control<ChangedEvent[]>(socket, 'index-service.changes')).slice(changesBeforeSync)
    expect(synced.filter((event) => event.changed.some((object) => object.id === 'task_peer_synced'))).toHaveLength(1)
    expect(await control<number>(socket, 'windows.count')).toBe(0)

    // A window opens again: it indexes nothing (no batch, no row written) and shows the synced task.
    await control(socket, 'index-service.idle')
    const beforeOpen = await control<IndexStats>(socket, 'index-service.stats')
    const reopened = page.context().waitForEvent('page')
    await control(socket, 'windows.open')
    const window = await reopened
    await window.waitForLoadState('domcontentloaded')
    await window.getByRole('button', { name: 'Tasks', exact: true }).click({ timeout: 30_000 })
    await expect(window.getByRole('button', { name: /^Synced from a peer with no window open/u }).first()).toBeVisible({ timeout: 20_000 })
    await control(socket, 'index-service.idle')
    const afterOpen = await control<IndexStats>(socket, 'index-service.stats')
    expect(afterOpen.writeBatches).toBe(beforeOpen.writeBatches)
    expect(afterOpen.indexedByVault).toEqual(beforeOpen.indexedByVault)
    // No in-window index: the vault folder holds no index.sqlite.
    expect(existsSync(join(vaultRoot, '.poutine', 'index.sqlite'))).toBe(false)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
