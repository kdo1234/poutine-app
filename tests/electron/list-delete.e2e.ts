import { expect, test } from './electronTest'
import { clickListRowTitle, launchWithControlSocket, listRowButton, realProfileWrites, removeTempRoot, testControl } from './electronHarness'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findVaultFile, vaultFolderFiles } from './vaultFiles'

type LaunchedApp = Awaited<ReturnType<typeof launchWithControlSocket>>

/** Answers the next native confirm Delete and picks Delete from the row's context menu. */
async function deleteFromRow(app: LaunchedApp['app'], socket: LaunchedApp['socket'], row: ReturnType<typeof listRowButton>) {
  await testControl(socket, 'native-dialog.answer-message-box', { button: 'Delete' })
  await clickListRowTitle(row, { button: 'right' })
  await app.page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click()
}

// A list delete (confirmed natively) drops the row and the file; the delete survives a relaunch;
// and Undo of a later delete brings the object back byte for byte.
test('objects deleted from a list stay deleted after relaunch, and Undo restores the bytes', async () => {
  let { app, socket } = await launchWithControlSocket()
  const root = app.root
  try {
    const seeds = () => findVaultFile(app.vaultPath!, 'task', /^name = "Order tomato seeds"$/mu)
    expect(seeds()).not.toBeNull()
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await deleteFromRow(app, socket, listRowButton(app.page, /^Order tomato seeds/u))
    await expect.poll(() => seeds()).toBeNull()
    await expect(listRowButton(app.page, /^Order tomato seeds/u)).toBeHidden()
    await app.close()

    ;({ app, socket } = await launchWithControlSocket({ root }))
    expect(seeds()).toBeNull()
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await expect(listRowButton(app.page, /^Draft a watering rota/u)).toBeVisible()
    await expect(listRowButton(app.page, /^Order tomato seeds/u)).toBeHidden()

    const note = () => findVaultFile(app.vaultPath!, 'note', /Garden ideas/u)
    const before = note()
    expect(before).not.toBeNull()
    await app.page.getByRole('button', { name: 'Notes', exact: true }).click()
    const row = listRowButton(app.page, /^Garden ideas/u)
    await deleteFromRow(app, socket, row)
    await expect.poll(() => note()).toBeNull()
    await expect(row).toBeHidden()
    // The relaunch also shows a "Tabs restored" notice with its own Undo.
    await app.page.getByRole('status').filter({ hasText: 'Deleted' }).getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => note()).toEqual(before)
    await expect(row).toBeVisible()
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// New task then Delete at once (removeJustCreated's neighbour in the UI): the confirm is answered
// by the harness, and no task file is left behind.
test('a task deleted right after New task leaves no file', async () => {
  const { app, socket } = await launchWithControlSocket()
  try {
    const { page } = app
    const before = Object.keys(vaultFolderFiles(app.vaultPath!, 'task')).sort()
    await page.getByRole('button', { name: 'Create task from sidebar' }).click()
    const panel = page.getByRole('region', { name: 'New task' })
    await panel.getByRole('textbox', { name: 'Name' }).fill('Throwaway task')
    // The file must exist first, or the delete below would not exercise removing a just-created object.
    await expect.poll(() => findVaultFile(app.vaultPath!, 'task', /Throwaway task/u)).not.toBeNull()
    await testControl(socket, 'native-dialog.answer-message-box', { button: 'Delete' })
    await page.getByRole('region', { name: 'Throwaway task' }).getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click()
    await expect(page.getByRole('region', { name: 'Throwaway task' })).toBeHidden()
    await expect.poll(() => findVaultFile(app.vaultPath!, 'task', /Throwaway task/u)).toBeNull()
    expect(findVaultFile(app.vaultPath!, 'task', /Throwaway task/u)).toBeNull()
    expect(Object.keys(vaultFolderFiles(app.vaultPath!, 'task')).sort()).toEqual(before)
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

/** A task file as the scheduler writes one: the fields in the kind's order, the occurrences naming their root. */
function seriesTaskToml(id: string, name: string, dueDate: string, rootId: string | null) {
  const fields: Record<string, string> = {
    format: '"poutine.task.v1"', id: `"${id}"`, createdAt: '2026-09-20T09:00:00.000Z', updatedAt: '2026-09-20T09:00:00.000Z',
    pinned: 'false', archived: 'false', name: `"${name}"`, sequence: '0', status: '"open"', assignees: '[]', urgent: 'false',
    dueDate, sourceQuoteText: '""', recurrence: '"weekly"', ...(rootId ? { recurrenceSourceId: `"${rootId}"` } : {}),
  }
  return `${Object.entries(fields).map(([key, value]) => `${key} = ${value}`).join('\n')}\n`
}

// Delete whole series (C7d): the chain's rows and files go in one operation, no occurrence comes
// back, and one Undo restores every member byte for byte.
test('Delete whole series removes every occurrence and one Undo restores them all', async () => {
  let { app } = await launchWithControlSocket()
  const root = app.root
  const ids = ['task_e2e_series01', 'task_e2e_series01_20990101', 'task_e2e_series01_20990108']
  try {
    await app.close()
    const taskDir = join(app.vaultPath!, 'task')
    mkdirSync(taskDir, { recursive: true })
    const written = new Map<string, string>()
    ids.forEach((id, index) => {
      const text = seriesTaskToml(id, 'Zzz Water the ferns', `2099-01-${String(1 + index * 7).padStart(2, '0')}`, index === 0 ? null : ids[0]!)
      writeFileSync(join(taskDir, `${id}.toml`), text)
      written.set(id, text)
    })
    const relaunched = await launchWithControlSocket({ root })
    app = relaunched.app
    const { socket } = relaunched
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    const rows = app.page.locator('.dock-row').filter({ hasText: /^Zzz Water the ferns/u })
    await expect(rows).toHaveCount(3)
    await testControl(socket, 'native-dialog.answer-message-box', { button: 'Delete' })
    await clickListRowTitle(listRowButton(app.page, /^Zzz Water the ferns/u), { button: 'right' })
    await app.page.getByRole('menu').getByRole('menuitem', { name: 'Delete whole series' }).click()
    await expect(rows).toHaveCount(0)
    for (const id of ids) await expect.poll(() => findVaultFile(app.vaultPath!, 'task', new RegExp(`^id = "${id}"$`, 'mu'))).toBeNull()
    // The scheduler must not respawn a deleted series.
    await app.page.waitForTimeout(2_000)
    expect(Object.keys(vaultFolderFiles(app.vaultPath!, 'task')).filter((file) => file.includes('series01'))).toEqual([])
    await app.page.getByRole('status').filter({ hasText: 'Deleted' }).getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(rows).toHaveCount(3)
    for (const id of ids) expect(readFileSync(join(taskDir, `${id}.toml`), 'utf8')).toBe(written.get(id))
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// Delete a source file (C7e): the metadata file and its binary go; one Undo brings both back byte
// for byte, and the reopened source still names the task it was linked to.
test('a deleted source file comes back with its bytes and its task link after Undo', async () => {
  let { app } = await launchWithControlSocket()
  const root = app.root
  const id = 'source_e2e_one'
  const bytes = Buffer.from([0, 255, 1, 254, 66])
  try {
    await app.close()
    mkdirSync(join(app.vaultPath!, 'task'), { recursive: true })
    mkdirSync(join(app.vaultPath!, 'source'), { recursive: true })
    mkdirSync(join(app.vaultPath!, 'assets', id), { recursive: true })
    writeFileSync(join(app.vaultPath!, 'task', 'task_e2e_linked01.toml'), seriesTaskToml('task_e2e_linked01', 'Zzz Linked task', '2099-02-01', null))
    const sourceToml = [
      'format = "poutine.source.v1"', `id = "${id}"`, 'createdAt = "2026-09-20T09:00:00.000Z"', 'updatedAt = "2026-09-20T09:00:00.000Z"',
      'pinned = false', 'archived = false', 'name = "Zzz Receipt"', 'mediaType = "other"', 'originalFileName = "a.bin"', 'assetPath = "assets/source_e2e_one/a.bin"', 'mimeType = "application/octet-stream"', `byteSize = ${bytes.length}`,
      'taskId = "task_e2e_linked01"', '',
    ].join('\n')
    const tomlPath = join(app.vaultPath!, 'source', `${id}.toml`)
    const binPath = join(app.vaultPath!, 'assets', id, 'a.bin')
    writeFileSync(tomlPath, sourceToml)
    writeFileSync(binPath, bytes)
    const relaunched = await launchWithControlSocket({ root })
    app = relaunched.app
    const { socket } = relaunched
    const sources = app.page.locator('div.sidebar').getByRole('button', { name: 'Sources', exact: true })
    await sources.scrollIntoViewIfNeeded()
    await sources.click()
    const row = listRowButton(app.page, /^Zzz Receipt/u)
    await deleteFromRow(app, socket, row)
    await expect(row).toBeHidden()
    expect(existsSync(tomlPath)).toBe(false)
    expect(existsSync(binPath)).toBe(false)
    await app.page.getByRole('status').filter({ hasText: 'Deleted' }).getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(row).toBeVisible()
    expect(readFileSync(tomlPath, 'utf8')).toBe(sourceToml)
    expect(readFileSync(binPath).equals(bytes)).toBe(true)
    // The task it is linked to lists it in its Sources section.
    await app.page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await clickListRowTitle(listRowButton(app.page, /^Zzz Linked task/u))
    await expect(app.page.getByRole('region', { name: /Zzz Linked task/u }).getByText('Zzz Receipt').first()).toBeVisible()
    await expect(app.page.getByText('Missing', { exact: true })).toHaveCount(0)
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})
