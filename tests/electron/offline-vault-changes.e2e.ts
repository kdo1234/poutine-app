import { gitBin } from '../../scripts/lib/gitBin.mjs'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { gitText } from '../gitText'
import { clickListRowTitle, deviceIndexRows, launchPoutine, launchWithControlSocket, realProfileWrites, removeTempRoot, testControl, type PoutineApp } from './electronHarness'

const git = (vault: string, ...args: string[]) => gitText(vault, args)

/** The commit the device index records the vault indexed up to (the catch-up's base). */
function indexedCommit(app: PoutineApp) {
  const rows = deviceIndexRows(app, "select value from index_state where key = 'indexedCommit'")
  return rows?.[0] ? String(rows[0].value) : ''
}

type IndexPathStats = {
  indexedPaths: Record<string, Record<string, number>>
  commitReadPaths: Record<string, Record<string, number>>
  vaults: Array<{ vaultId: string; root: string }>
  rebuilds: number
}

/** How many batches indexed `path`, and how many of those were the commit re-reading it (STORE-11). */
async function indexPathCounts(socket: string, root: string, path: string) {
  const stats = await testControl<IndexPathStats>(socket, 'index-service.stats')
  const vaultId = stats.vaults.find((vault) => vault.root === root)?.vaultId ?? ''
  return {
    vaultId,
    reads: vaultId ? stats.indexedPaths[vaultId]?.[path] ?? 0 : 0,
    commitReads: vaultId ? stats.commitReadPaths[vaultId]?.[path] ?? 0 : 0,
    rebuilds: stats.rebuilds,
  }
}

/** Waits for the vault-open snapshot: git on Windows takes long enough that HEAD is not there at launch. */
async function firstCommit(vault: string) {
  await expect.poll(() => spawnSync(gitBin, ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: vault }).status, { timeout: 30_000 }).toBe(0)
}

// A LAN sync the Mac helper (a separate process) applied while no Poutine window was open
// must show up after the next launch. The device index service opens the vault without
// scanning it: it catches up on what git says changed between the commit the index records
// and HEAD (electron/indexServiceHost.ts, STORE-11); the window indexes nothing. The sync is
// modelled as what it is on disk: files the helper wrote, committed.
test('a sync committed while the app was closed shows up after relaunch', async () => {
  let app = await launchPoutine({ vault: 'seeded' })
  const vault = app.vaultPath!
  try {
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(app.page.locator('.dock-row').filter({ hasText: 'Order tomato seeds' })).toBeVisible()
    await expect(app.page.locator('.dock-row').filter({ hasText: 'Draft a watering rota' })).toBeVisible()
    // The device index records the commit it holds every change up to (the catch-up's base).
    await expect.poll(() => indexedCommit(app), { timeout: 20_000 }).toMatch(/^[0-9a-f]{40}$/u)
  } finally {
    await app.close()
  }

  // While closed, the helper syncs: a peer added a task, renamed another, deleted a third.
  writeFileSync(join(vault, 'task', 'task_offline01.toml'), [
    'format = "poutine.task.v1"',
    'id = "task_offline01"',
    'createdAt = 2026-09-20T09:00:00.000Z',
    'updatedAt = 2026-09-20T09:00:00.000Z',
    'pinned = false',
    'archived = false',
    'name = "Added while Poutine was closed"',
    'sequence = 0',
    'status = "open"',
    'assignees = []',
    'urgent = false',
    'sourceQuoteText = ""',
    'recurrence = ""',
    '',
  ].join('\n'))
  const seedsPath = join(vault, 'task', 'task_demo_order_seeds.toml')
  writeFileSync(seedsPath, readFileSync(seedsPath, 'utf8').replace(/^name = ".*"$/mu, 'name = "Order tomato and basil seeds"'))
  rmSync(join(vault, 'task', 'task_demo_water_rota.toml'))
  git(vault, 'add', '-A', 'task')
  git(vault, '-c', 'user.name=Peer', '-c', 'user.email=peer@poutine.local', 'commit', '-q', '-m', 'Sync from peer')

  app = await launchPoutine({ vault: 'seeded', root: app.root })
  try {
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    const rows = app.page.locator('.dock-row')
    await expect(rows.filter({ hasText: 'Added while Poutine was closed' })).toBeVisible({ timeout: 20_000 })
    await expect(rows.filter({ hasText: 'Order tomato and basil seeds' })).toBeVisible()
    await expect(rows.filter({ hasText: 'Draft a watering rota' })).toHaveCount(0)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// STORE-11: snapshots are where edits other apps made enter; for the vault closed, the vault-open one. A task
// file edited on disk while the app was closed (nothing committed) is committed by the
// vault-open snapshot, a job of the vault's write queue, and indexed by the index service's
// catch-up, a later job of the same queue (electron/vaultOpenSnapshot.test.ts runs the same
// sequence without the app).
test('an edit another app made while the app was closed is committed at vault open and listed', async () => {
  let app = await launchPoutine({ vault: 'seeded' })
  const vault = app.vaultPath!
  try {
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(app.page.locator('.dock-row').filter({ hasText: 'Order tomato seeds' })).toBeVisible()
    await expect.poll(() => indexedCommit(app), { timeout: 20_000 }).toMatch(/^[0-9a-f]{40}$/u)
  } finally {
    await app.close()
  }

  const relativePath = 'task/task_demo_order_seeds.toml'
  await firstCommit(vault)
  const headBefore = git(vault, 'rev-parse', 'HEAD')
  const seedsPath = join(vault, relativePath)
  writeFileSync(seedsPath, readFileSync(seedsPath, 'utf8').replace(/^name = ".*"$/mu, 'name = "Order seeds edited in another app"'))
  expect(git(vault, 'status', '--porcelain', '--', relativePath)).not.toBe('')

  app = await launchPoutine({ vault: 'seeded', root: app.root })
  try {
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(app.page.locator('.dock-row').filter({ hasText: 'Order seeds edited in another app' })).toBeVisible({ timeout: 20_000 })
    // The snapshot committed the edit as Poutine's own commit.
    expect(git(vault, 'status', '--porcelain', '--', relativePath)).toBe('')
    expect(git(vault, 'log', '--format=%H', `${headBefore}..HEAD`, '--', relativePath)).toMatch(/^[0-9a-f]{40}/u)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// STORE-11: an edit another app makes while the app runs, of a file no batch has read since the
// recorded commit, is committed by the next snapshot (window focus, the 5-minute timer; here the
// test control socket submits one). That commit reads the file once — a file a batch already read
// is not re-read on commit — and the list shows the edit with no reindex
// (electron/vaultOpenSnapshot.test.ts runs the snapshot without the app).
test('an edit another app made while the app runs is listed after the next snapshot, with no reindex', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const { app, socket } = await launchWithControlSocket({ root })
  const vault = app.vaultPath!
  try {
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    const rows = app.page.locator('.dock-row')
    await expect(rows.filter({ hasText: 'Order tomato seeds' })).toBeVisible()
    await firstCommit(vault)
    // HEAD is read on every try: a second commit can follow the first snapshot.
    await expect.poll(async () => await indexedCommit(app) === git(vault, 'rev-parse', 'HEAD'), { timeout: 20_000 }).toBe(true)
    await testControl(socket, 'index-service.idle')
    const relativePath = 'task/task_demo_order_seeds.toml'
    const before = await indexPathCounts(socket, vault, relativePath)
    expect(before.vaultId).not.toBe('')

    const headBefore = git(vault, 'rev-parse', 'HEAD')
    const seedsPath = join(vault, relativePath)
    writeFileSync(seedsPath, readFileSync(seedsPath, 'utf8').replace(/^name = ".*"$/mu, 'name = "Order seeds edited while Poutine runs"'))
    expect(git(vault, 'status', '--porcelain', '--', relativePath)).not.toBe('')

    // A window focus can submit its own snapshot first, so this one may find nothing left to commit.
    // It runs after any earlier one in the write queue: once it answers, the edit must be committed.
    await testControl(socket, 'vault.snapshot')
    await expect(rows.filter({ hasText: 'Order seeds edited while Poutine runs' })).toBeVisible({ timeout: 20_000 })
    // Committed as Poutine's own snapshot, and recorded as indexed only with the edit read.
    expect(git(vault, 'log', '--format=%H', `${headBefore}..HEAD`, '--', relativePath)).toMatch(/^[0-9a-f]{40}/u)
    expect(git(vault, 'status', '--porcelain', '--', relativePath)).toBe('')
    expect(indexedCommit(app)).toBe(git(vault, 'rev-parse', 'HEAD'))
    const after = await indexPathCounts(socket, vault, relativePath)
    // No batch had read this path, so the commit reads it once and does not rebuild.
    expect(after.commitReads).toBe(before.commitReads + 1)
    expect(after.reads).toBe(before.reads + 1)
    expect(after.rebuilds).toBe(before.rebuilds)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// The rule (S21e, STORE-11): a file a batch already read is not re-read on commit. An in-app
// save is one queue batch; the auto commit that records it reads nothing more for that path.
test('a file a batch already read is not re-read on commit', async () => {
  const { app, socket } = await launchWithControlSocket()
  const vault = app.vaultPath!
  const relativePath = 'task/task_demo_order_seeds.toml'
  try {
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(app.page.locator('.dock-row').filter({ hasText: 'Order tomato seeds' })).toBeVisible()
    await firstCommit(vault)
    // HEAD is read on every try: a second commit can follow the first snapshot.
    await expect.poll(async () => await indexedCommit(app) === git(vault, 'rev-parse', 'HEAD'), { timeout: 20_000 }).toBe(true)
    await testControl(socket, 'index-service.idle')
    const before = await indexPathCounts(socket, vault, relativePath)
    expect(before.vaultId).not.toBe('')
    await firstCommit(vault)
    const headBefore = git(vault, 'rev-parse', 'HEAD')

    await clickListRowTitle(app.page.locator('.dock-row').filter({ hasText: 'Order tomato seeds' }))
    await app.page.getByRole('region', { name: 'Order tomato seeds' }).getByRole('textbox', { name: 'Name' }).fill('Order tomato seeds once')
    await expect.poll(() => readFileSync(join(vault, relativePath), 'utf8').includes('name = "Order tomato seeds once"'), { timeout: 20_000 }).toBe(true)
    await expect.poll(async () => {
      await testControl(socket, 'index-service.idle')
      return indexedCommit(app) === git(vault, 'rev-parse', 'HEAD') && git(vault, 'rev-parse', 'HEAD') !== headBefore
    }, { timeout: 20_000 }).toBe(true)

    const after = await indexPathCounts(socket, vault, relativePath)
    expect(after.reads).toBeGreaterThan(before.reads)
    expect(after.commitReads).toBe(before.commitReads)
    expect(after.rebuilds).toBe(before.rebuilds)
    await expect(app.page.getByRole('region', { name: 'Order tomato seeds' }).getByRole('textbox', { name: 'Name' })).toHaveValue('Order tomato seeds once')
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
