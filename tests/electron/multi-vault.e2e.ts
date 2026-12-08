import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, test } from './electronTest'
import { hermeticSettings, launchPoutine, launchWithControlSocket, realProfileWrites, removeTempRoot, testControl, type PoutineApp } from './electronHarness'
import { findVaultFile } from './vaultFiles'
import { trustedVaultRootsFileName } from '../../electron/vaultRootTrust'

const workVaultId = 'vault_e2ework00001'

/** A second vault ("Work") with one open task, registered in the temp profile unless `registered` is false. */
function seedWorkVault(root: string, options: { registered?: boolean } = {}) {
  const work = join(root, 'work-vault')
  mkdirSync(join(work, 'settings'), { recursive: true })
  mkdirSync(join(work, 'task'), { recursive: true })
  writeFileSync(join(work, 'settings', 'settings.yaml'), `format: poutine.settings.v1\nvaultId: ${workVaultId}\ncreatedAt: "2026-09-01T00:00:00.000Z"\nname: Work\nsystemPrompt: ""\n`)
  writeFileSync(join(work, 'task', 'task_e2e_work_audit.toml'), [
    'format = "poutine.task.v1"',
    'id = "task_e2e_work_audit"',
    'createdAt = 2026-09-20T09:00:00.000Z',
    'updatedAt = 2026-09-20T09:00:00.000Z',
    'pinned = false',
    'archived = false',
    'name = "Audit the work vault"',
    'sequence = 0',
    'status = "open"',
    'assignees = []',
    'urgent = false',
    'sourceQuoteText = ""',
    'recurrence = ""',
    '',
  ].join('\n'))
  const userData = join(root, 'profile', 'userData')
  mkdirSync(userData, { recursive: true })
  writeFileSync(join(userData, 'settings.json'), `${JSON.stringify({
    ...hermeticSettings,
    ...(options.registered === false ? {} : { vaults: { [workVaultId]: { id: workVaultId, name: 'Work', path: work } } }),
  }, null, 2)}\n`)
  return work
}

/** The vault registry main keeps in the profile's settings.json. */
function registeredVaults(root: string): Record<string, { id: string; path: string }> {
  const settings = JSON.parse(readFileSync(join(root, 'profile', 'userData', 'settings.json'), 'utf8')) as { vaults?: Record<string, { id: string; path: string }> }
  return settings.vaults ?? {}
}

/** Reads the device index answered `unavailable`, over every vault (READ-5). */
async function unavailableReads(socket: string) {
  const stats = await testControl<{ unavailableReads: Record<string, number> }>(socket, 'index-service.stats')
  return Object.values(stats.unavailableReads).reduce((sum, count) => sum + count, 0)
}

/** Window sessions (volatile: main keeps them in session-state.json beside settings.json). */
function savedWindows(root: string): Array<{ vaultId?: string; vaultIds?: string[] }> {
  const path = join(root, 'profile', 'userData', 'session-state.json')
  if (!existsSync(path)) return []
  const state = JSON.parse(readFileSync(path, 'utf8')) as { windows?: Record<string, { vaultId?: string; vaultIds?: string[] }> }
  return Object.values(state.windows ?? {})
}

// M2: mount a known vault beside the open one from the sidebar vault switcher —
// the task list merges both vaults (rows badged with their vault), the window
// title counts the mounted vault, the set is persisted on the window session —
// then unmount it and the list and title return to the one vault.

/** Mounts the "Work" vault beside the primary from the vault switcher; the primary's name. */
async function mountWorkBeside(app: PoutineApp) {
  const { page } = app
  const vaultName = basename(app.vaultPath!)
  await page.getByRole('button', { name: `Switch vault (current: ${vaultName})` }).click()
  await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: 'Mount “Work” beside' }).click()
  await expect.poll(() => page.title()).toBe(`${vaultName} +1 — Poutine`)
  return vaultName
}
test('mounts a second vault beside the open one, merges its tasks, then unmounts it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  seedWorkVault(root)
  const { app, socket } = await launchWithControlSocket({ root })
  try {
    const { page } = app
    const vaultName = basename(app.vaultPath!)
    await expect.poll(() => page.title()).toBe(`${vaultName} — Poutine`)

    await page.getByRole('button', { name: `Switch vault (current: ${vaultName})` }).click()
    await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: 'Mount “Work” beside' }).click()
    await expect.poll(() => page.title()).toBe(`${vaultName} +1 — Poutine`)
    await expect.poll(() => savedWindows(root).some((window) => window.vaultIds?.includes(workVaultId))).toBe(true)

    await page.getByRole('button', { name: 'Tasks', exact: true }).click()
    const workRow = page.locator('.dock-row').filter({ hasText: 'Audit the work vault' })
    await expect(workRow).toBeVisible()
    await expect(workRow.locator('.preview-vault-badge')).toContainText('Work')
    // The open vault's own tasks are still listed, badged with their vault.
    const ownRow = page.locator('.dock-row').filter({ hasText: 'Order tomato seeds' })
    await expect(ownRow.locator('.preview-vault-badge')).toContainText(vaultName)

    // A row of the other vault opens there: Work is brought forward, the first vault stays mounted.
    // It switches straight to the id it is mounted under, so no read answers "unavailable"
    // mid-switch (no flash of the outage message).
    const unavailableBefore = await unavailableReads(socket)
    await workRow.click()
    await expect.poll(() => page.title()).toBe('Work +1 — Poutine')
    await expect(page.getByRole('region', { name: 'Audit the work vault' })).toBeVisible()
    await expect.poll(() => savedWindows(root).some((window) => window.vaultId === workVaultId && (window.vaultIds ?? []).length === 2)).toBe(true)

    // Back to the first vault from the switcher (it is mounted, so it is brought forward too).
    await page.getByRole('button', { name: 'Switch vault (current: Work)' }).click()
    await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: vaultName, exact: true }).click()
    await expect.poll(() => page.title()).toBe(`${vaultName} +1 — Poutine`)
    await expect(ownRow).toBeVisible()
    await testControl(socket, 'index-service.idle')
    expect(await unavailableReads(socket) - unavailableBefore).toBe(0)

    await page.getByRole('button', { name: `Switch vault (current: ${vaultName})` }).click()
    await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: 'Unmount “Work”' }).click()
    await expect.poll(() => page.title()).toBe(`${vaultName} — Poutine`)
    await page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(workRow).toHaveCount(0)
    await expect(ownRow.locator('.preview-vault-badge')).toHaveCount(0)
    await expect.poll(() => savedWindows(root).every((window) => !window.vaultIds)).toBe(true)
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// M2 step 7: a merged list loads more past its first page through the session
// cursor, filters to one vault, and "New" asks which vault it creates in.
test('merged task list loads more past 250 rows, filters by vault and asks where New goes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const work = seedWorkVault(root)
  for (let index = 0; index < 300; index += 1) {
    const id = `task_e2e_bulk_${String(index).padStart(3, '0')}`
    writeFileSync(join(work, 'task', `${id}.toml`), [
      'format = "poutine.task.v1"',
      `id = "${id}"`,
      'createdAt = 2026-09-10T09:00:00.000Z',
      `updatedAt = 2026-09-10T09:${String(index % 60).padStart(2, '0')}:00.000Z`,
      'pinned = false',
      'archived = false',
      `name = "Bulk work task ${index}"`,
      'sequence = 0',
      'status = "open"',
      'assignees = []',
      'urgent = false',
      'sourceQuoteText = ""',
      'recurrence = ""',
      '',
    ].join('\n'))
  }
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    const vaultName = await mountWorkBeside(app)

    await page.getByRole('button', { name: 'Tasks', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Tasks' })
    const loadMore = panel.getByRole('button', { name: /Load more/u })
    // The first page (250) is revealed 100 rows at a time, then the next cursor page is fetched.
    await loadMore.click()
    await loadMore.click()
    await expect(loadMore).toContainText('250 /')
    await loadMore.click()
    // The next cursor page holds the rest: 305 open tasks (300 bulk + Work's own + the seeded
    // vault's), under its 500 and the 400 now revealed, so every row shows and the button goes.
    // (Not count() then innerText(): the button can go between the two, and innerText() then
    // waits for it until the poll times out.)
    await expect(loadMore).toHaveCount(0)
    // The list windows its rows (item 79a): only the rows in view are mounted, so scroll the
    // list from top to bottom and count the distinct rows it showed on the way.
    const shownRows = await panel.locator('.dock-row').first().evaluate(async (first) => {
      const scrollers: HTMLElement[] = []
      for (let el = first.parentElement; el; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible') scrollers.push(el)
      }
      const seen = new Set<string>()
      const region = first.closest('[role="region"]') ?? document
      const collect = () => region.querySelectorAll('.dock-row').forEach((row) => seen.add(row.textContent ?? ''))
      // A loaded machine can draw a step's rows after the 60 ms wait, so sweep again for the ones missed.
      for (let sweep = 0; sweep < 4 && seen.size < 305; sweep += 1) {
        for (const scroller of scrollers) scroller.scrollTop = 0
        await new Promise((resolve) => setTimeout(resolve, 150))
        for (let step = 0; step < 400; step += 1) {
          collect()
          let moved = false
          for (const scroller of scrollers) {
            const before = scroller.scrollTop
            scroller.scrollTop = before + Math.max(200, scroller.clientHeight / 2)
            if (scroller.scrollTop !== before) moved = true
          }
          await new Promise((resolve) => setTimeout(resolve, 60 * (sweep + 1)))
          if (!moved) break
        }
        collect()
      }
      return [...seen]
    })
    expect(shownRows).toHaveLength(305)
    expect(shownRows.some((text) => text.includes('Bulk work task 0'))).toBe(true)
    await panel.locator('.dock-row').first().evaluate((first) => {
      for (let el = first.parentElement; el; el = el.parentElement) el.scrollTop = 0
    })

    // Filter the merged list to the first vault only.
    await panel.getByRole('combobox', { name: 'Vault' }).selectOption({ label: vaultName })
    await expect(panel.locator('.dock-row').filter({ hasText: 'Bulk work task' })).toHaveCount(0)
    await expect(panel.locator('.dock-row').filter({ hasText: 'Order tomato seeds' })).toBeVisible()
    await panel.getByRole('combobox', { name: 'Vault' }).selectOption({ label: 'All vaults' })

    // "New" on the merged list asks which vault.
    await panel.getByRole('button', { name: 'New task', exact: true }).click()
    const menu = page.getByRole('menu', { name: 'New task in vault' })
    await expect(menu.getByRole('menuitem', { name: 'In Work' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: `In ${vaultName}` })).toBeVisible()
    // Creating in Work brings Work forward, then opens the new task there.
    await menu.getByRole('menuitem', { name: 'In Work' }).click()
    await expect.poll(() => page.title()).toBe('Work +1 — Poutine')
    const draft = page.getByRole('region', { name: 'New task' })
    await expect(draft).toBeVisible()
    await draft.getByRole('textbox', { name: 'Name' }).fill('Created in the work vault')
    await expect.poll(() => findVaultFile(work, 'task', /^name = "Created in the work vault"$/mu)?.name ?? '', { timeout: 15_000 }).toMatch(/^task_/u)
    expect(findVaultFile(app.vaultPath!, 'task', /^name = "Created in the work vault"$/mu)).toBeNull()
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// M2: the window's own vault is a copy of a known vault (a folder copied in Finder) — the same
// confirmation a mounted copy gets offers it its own identity; then it is indexed as its own
// vault, and the original's folder is untouched and mounts beside it with its own rows.
test('opens a copied folder as the window’s vault: offers it its own identity, then it is its own vault and the original is untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const work = seedWorkVault(root)
  const copy = join(root, 'vault')
  cpSync(work, copy, { recursive: true })
  writeFileSync(join(copy, 'settings', 'settings.yaml'), `format: poutine.settings.v1\nvaultId: ${workVaultId}\ncreatedAt: "2026-09-01T00:00:00.000Z"\nname: Work copy\nsystemPrompt: ""\n`)
  writeFileSync(join(copy, 'task', 'task_e2e_copy_only.toml'), readFileSync(join(work, 'task', 'task_e2e_work_audit.toml'), 'utf8')
    .replace('task_e2e_work_audit', 'task_e2e_copy_only')
    .replace('Audit the work vault', 'Only in the copy'))
  const originalSettings = readFileSync(join(work, 'settings', 'settings.yaml'), 'utf8')
  const app = await launchPoutine({ vault: 'empty', root })
  try {
    const { page } = app
    const prompt = page.getByRole('alert', { name: 'Copied vault' })
    await expect(prompt).toContainText(work)
    await expect(prompt).toContainText('Opening it needs the copy to get its own identity')
    await prompt.getByRole('button', { name: 'Give the copy its own identity' }).click()
    await expect(prompt).toHaveCount(0)
    const copyId = () => /^vaultId: (\S+)$/mu.exec(readFileSync(join(copy, 'settings', 'settings.yaml'), 'utf8'))?.[1] ?? ''
    await expect.poll(copyId).toMatch(/^vault_/u)
    expect(copyId()).not.toBe(workVaultId)
    expect(readFileSync(join(work, 'settings', 'settings.yaml'), 'utf8')).toBe(originalSettings)
    await expect.poll(() => page.title()).toBe('Work copy — Poutine')

    // Its own rows, under its own id.
    await page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(page.locator('.dock-row').filter({ hasText: 'Only in the copy' })).toBeVisible()
    await expect(page.locator('.dock-row').filter({ hasText: 'Audit the work vault' })).toHaveCount(1)

    // The original mounts beside it as another vault, with its own rows.
    await page.getByRole('button', { name: 'Switch vault (current: Work copy)' }).click()
    await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: 'Mount “Work” beside' }).click()
    await expect.poll(() => page.title()).toBe('Work copy +1 — Poutine')
    const auditRows = page.locator('.dock-row').filter({ hasText: 'Audit the work vault' })
    await expect(auditRows).toHaveCount(2)
    await expect.poll(async () => (await auditRows.locator('.preview-vault-badge').allInnerTexts()).map((text) => text.split('\n').at(-1)?.trim()).sort()).toEqual(['Work', 'Work copy'])
    await expect(page.locator('.dock-row').filter({ hasText: 'Only in the copy' }).locator('.preview-vault-badge')).toContainText('Work copy')
    expect(readFileSync(join(work, 'settings', 'settings.yaml'), 'utf8')).toBe(originalSettings)
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// A vault mounted beside the open one keeps its own sync-conflict inbox: the Sync panel lists
// it under that vault, and resolving it runs in that vault's inbox and repository — never the
// window's primary vault's (the helper serves each mounted vault its own sync context).
test('lists and resolves the sync conflicts of a vault mounted beside the open one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const work = seedWorkVault(root)
  const inboxPath = join(work, '.poutine', 'sync', 'conflict-inbox.json')
  // A field conflict as a sync records it: the inbox entry and its conflict copy (the field's
  // two TOML values). Since SY1 an entry with no copy has nothing to check the file
  // against and is refused ("re-sync to rebuild this conflict").
  const conflictCopyPath = '.poutine/sync/conflicts/ipad_e2e_task_task_e2e_work_audit.toml#name.json'
  mkdirSync(join(work, '.poutine', 'sync', 'conflicts'), { recursive: true })
  writeFileSync(join(work, conflictCopyPath), `${JSON.stringify({
    id: 'task/task_e2e_work_audit.toml#name',
    path: 'task/task_e2e_work_audit.toml',
    objectType: 'task',
    field: 'name',
    localValue: '"Audit the work vault"',
    remoteValue: '"Audit the work vault on the iPad"',
  }, null, 2)}\n`)
  writeFileSync(inboxPath, `${JSON.stringify([{
    id: 'ipad_e2e:task/task_e2e_work_audit.toml#name',
    objectPath: 'task/task_e2e_work_audit.toml',
    objectType: 'task',
    device: 'E2E iPad',
    autoMergedFields: [],
    pendingFields: ['name'],
    conflictCopyPath,
    lifecycle: 'temporary',
    detectedAt: '2026-09-20T09:00:00.000Z',
  }], null, 2)}\n`)
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    const vaultName = await mountWorkBeside(app)
    // No merge from that device is pending (no imported branch): the resolution is recorded
    // with a save commit in Work (Area 3 finding 3), never a merge looked up for that device.
    await page.getByRole('button', { name: 'Open command palette' }).click()
    await page.getByRole('combobox', { name: 'Search commands' }).fill('Sync')
    await page.getByRole('option', { name: /^Sync/u }).first().click()
    const workConflicts = page.getByRole('group', { name: 'Conflicts in Work' })
    await expect(workConflicts.getByText('task/task_e2e_work_audit.toml')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('group', { name: `Conflicts in ${vaultName}` }).getByText('task/task_e2e_work_audit.toml')).toHaveCount(0)

    await workConflicts.getByRole('button', { name: 'Resolve' }).click()
    await page.getByRole('dialog', { name: 'Resolve task/task_e2e_work_audit.toml' }).getByRole('button', { name: 'Apply' }).click()
    await expect(workConflicts.getByText('task/task_e2e_work_audit.toml')).toHaveCount(0, { timeout: 30_000 })
    expect(JSON.parse(readFileSync(inboxPath, 'utf8'))).toEqual([])
    await expect(page.getByText('No sync conflicts.')).toBeVisible()
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// Multi-vault audit: a vault picked in "Mount another vault…" (no registry record yet) must join
// the registry through the window's mounted-set save, or a relaunch drops it, a clip to it is
// refused and its unmount forgets its index rows. No pre-seeded registry here.
test('mounts a vault picked in the folder chooser: it joins the registry, comes back on relaunch and keeps its index rows after unmount', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const work = seedWorkVault(root, { registered: false })
  const { app: first, socket } = await launchWithControlSocket({ root })
  const vaultName = basename(first.vaultPath!)
  try {
    const { page } = first
    await expect.poll(() => page.title()).toBe(`${vaultName} — Poutine`)
    expect(registeredVaults(root)[workVaultId]).toBeUndefined()
    await testControl(socket, 'native-dialog.answer-open', { path: work })
    await page.getByRole('button', { name: `Switch vault (current: ${vaultName})` }).click()
    await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: 'Mount another vault…' }).click()
    await expect.poll(() => page.title()).toBe(`${vaultName} +1 — Poutine`)
    await expect.poll(() => registeredVaults(root)[workVaultId]?.path).toBe(work)
    await expect.poll(() => savedWindows(root).some((window) => window.vaultIds?.includes(workVaultId))).toBe(true)
  } finally {
    await first.close()
  }
  const { app: second } = await launchWithControlSocket({ root })
  try {
    const { page } = second
    // Remounted from the saved set: the registry knows it now.
    await expect.poll(() => page.title()).toBe(`${vaultName} +1 — Poutine`)
    await page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(page.locator('.dock-row').filter({ hasText: 'Audit the work vault' })).toBeVisible()
    await page.getByRole('button', { name: `Switch vault (current: ${vaultName})` }).click()
    await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: 'Unmount “Work”' }).click()
    await expect.poll(() => page.title()).toBe(`${vaultName} — Poutine`)
    await testControl(socket, 'index-service.idle')
    // A known vault the window let go of keeps its device index rows.
    const stats = await testControl<{ vaults: Array<{ vaultId: string }> }>(socket, 'index-service.stats')
    expect(stats.vaults.map((vault) => vault.vaultId)).toContain(workVaultId)
  } finally {
    await second.close()
    expect(realProfileWrites(second)).toEqual([])
    removeTempRoot(second)
  }
})

// SEC-1: a window's file IPC reaches only a vault it opened, and never a vault folder itself
// (a delete of it would take the whole vault with its .git, a move would put it in another vault).

test('a window reads and writes only the vaults it opened, and never a vault folder itself', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const work = seedWorkVault(root)
  // Trusted the way the chooser leaves it, so what refuses it below is that this window has not mounted it.
  writeFileSync(join(root, 'profile', 'userData', trustedVaultRootsFileName), `${JSON.stringify({ version: 1, roots: [work] })}\n`)
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    const vaultPath = app.vaultPath!
    const vaultName = basename(vaultPath)
    await expect.poll(() => page.title()).toBe(`${vaultName} — Poutine`)
    const attempt = (call: string, args: string[]) => page.evaluate(async ({ call, args }) => {
      const api = (window as unknown as { poutine: Record<string, (...values: string[]) => Promise<unknown>> }).poutine
      try {
        const method = api[call]
        if (!method) throw new Error(`poutine.${call} is not exposed`)
        await method(...args)
        return 'ok'
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }, { call, args })
    const workTask = join(work, 'task', 'task_e2e_work_audit.toml')
    // Work is a trusted, registered vault, but this window never opened it.
    expect(await attempt('readFile', [workTask])).toContain('has not mounted')
    expect(await attempt('writeFile', [join(work, 'note', 'planted.md'), 'planted'])).toContain('has not mounted')
    expect(existsSync(join(work, 'note', 'planted.md'))).toBe(false)
    // The open vault's folder itself is no file to delete or move. Its .git comes from the app's
    // open, which can land after the title: wait for it, so the check after the refusals means
    // they left it in place.
    await expect.poll(() => existsSync(join(vaultPath, '.git'))).toBe(true)
    expect(await attempt('deleteFile', [vaultPath])).toContain('vault folder itself')
    expect(await attempt('moveFile', [vaultPath, join(work, 'moved')])).toContain('vault folder itself')
    expect(existsSync(join(vaultPath, '.git'))).toBe(true)
    // Opened beside: now readable.
    await page.getByRole('button', { name: `Switch vault (current: ${vaultName})` }).click()
    await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: 'Mount “Work” beside' }).click()
    await expect.poll(() => page.title()).toBe(`${vaultName} +1 — Poutine`)
    expect(await attempt('readFile', [workTask])).toBe('ok')
    // Still never a move from one vault into the other.
    expect(await attempt('moveFile', [join(vaultPath, 'settings', 'settings.yaml'), join(work, 'settings', 'stolen.yaml')])).toContain('same vault')
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})
