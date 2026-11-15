import { runGit } from '../../electron/commandRunner'
import { withRepoWriteLock } from '../../electron/repoWriteLock'
import { expect, test } from './electronTest'
import { clickListRowTitle, launchWithControlSocket, listRowButton, openListRow, realProfileWrites, removeTempRoot, testControl } from './electronHarness'
import { findVaultFile } from './vaultFiles'

type LaunchedApp = Awaited<ReturnType<typeof launchWithControlSocket>>

/**
 * Deletes "Order tomato seeds" from its list row, confirmed once, and restores it by Undo.
 * `underLock` runs the rest once the confirm is on screen (held until then, electron/nativeDialogGuard.ts),
 * so a lock it takes is held across the delete and the Undo but not across the delete's check, which
 * settles pending writes and commits first and would stall behind the lock.
 */
async function deleteSeedsTaskAndUndo(app: LaunchedApp['app'], socket: LaunchedApp['socket'], underLock: <T>(run: () => Promise<T>) => Promise<T> = (run) => run()) {
  const { page } = app
  const taskFile = () => findVaultFile(app.vaultPath!, 'task', /^name = "Order tomato seeds"$/mu)
  const before = taskFile()
  expect(before).not.toBeNull()
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  const row = listRowButton(page, /^Order tomato seeds/u)

  await testControl(socket, 'native-dialog.answer-message-box', { button: 'Delete' })
  await testControl(socket, 'native-dialog.hold-message-box', {})
  await clickListRowTitle(row, { button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click()
  const confirms = () => app.nativeDialogs().filter((dialog) => dialog.kind === 'message-box')
  await expect.poll(() => confirms().length).toBe(1)
  expect(confirms()[0]).toMatchObject({ message: 'Delete task "Order tomato seeds"', answered: 'Delete' })
  await underLock(async () => {
    await testControl(socket, 'native-dialog.release-message-box', {})
    await expect.poll(() => taskFile()).toBeNull()
    await expect(row).toBeHidden()

    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => taskFile()).toEqual(before)
    await expect(row).toBeVisible()
  })
}

// The harness answers every native message box Cancel (electron/nativeDialogGuard.ts), so a
// destructive confirm is refused unless the spec queues the button it presses first, through
// the test control socket: a delete is then confirmed the way the user would, and only once.
test('a destructive confirm is cancelled by default and accepted once its button is queued', async () => {
  const { app, socket } = await launchWithControlSocket()
  try {
    const { page } = app
    const noteFile = () => findVaultFile(app.vaultPath!, 'note', /Garden ideas/u)
    await page.getByRole('button', { name: 'Notes', exact: true }).click()
    await openListRow(page, 'Garden ideas')
    await page.getByRole('textbox', { name: 'Note body' }).waitFor()
    const deleteNote = async () => {
      await page.getByRole('region', { name: 'Garden ideas' }).getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click()
    }
    const confirms = () => app.nativeDialogs().filter((dialog) => dialog.kind === 'message-box')

    await deleteNote()
    await expect.poll(() => confirms().length).toBe(1)
    expect(confirms()[0]).toMatchObject({ message: 'Delete note "Garden ideas"' })
    expect(confirms()[0]).not.toHaveProperty('answered')
    expect(noteFile()).not.toBeNull()

    await testControl(socket, 'native-dialog.answer-message-box', { button: 'Delete' })
    await deleteNote()
    await expect.poll(() => confirms().length).toBe(2)
    expect(confirms()[1]).toMatchObject({ message: 'Delete note "Garden ideas"', answered: 'Delete' })
    await expect.poll(() => noteFile()).toBeNull()
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// Delete from a list row (63b): the row's context menu asks the same native confirm, the queued
// Delete accepts it, the task's file leaves the vault, and the notice's Undo puts it back as it was.
// The task is one nothing refers to (a task with a child task cannot be deleted).
test('a task deleted from its list row is confirmed, removed from the vault, and restored by Undo', async () => {
  const { app, socket } = await launchWithControlSocket()
  try {
    await deleteSeedsTaskAndUndo(app, socket)
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// Undo can land before the delete's commit: another writer holds the repo lock, so the auto
// commit waits (R10). The restored bytes are what HEAD already records, so that commit finds
// nothing to record. History is whole, and the save-commit invariant must not call it lost.
test('a task restored by Undo before its delete was committed leaves its history unchanged', async () => {
  const { app, socket } = await launchWithControlSocket()
  try {
    const vault = app.vaultPath!
    const path = `task/${findVaultFile(vault, 'task', /^name = "Order tomato seeds"$/mu)!.name}`
    const history = async () => (await runGit(vault, ['log', '--format=%h', '--', path])).stdout
    await expect.poll(history).not.toBe('')
    const before = await history()
    try {
      await deleteSeedsTaskAndUndo(app, socket, (run) => withRepoWriteLock(vault, run))
    } finally {
      await app.close()
    }
    expect(await history()).toBe(before)
    expect((await runGit(vault, ['status', '--porcelain', '--', path])).stdout).toBe('')
  } finally {
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})
