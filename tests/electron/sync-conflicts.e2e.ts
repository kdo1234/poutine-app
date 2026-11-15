import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { gitText } from '../gitText'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'
import { conflictInboxRelativePath, localSaveConflictFiles } from '../../src/services/localSaveConflictInbox'

const git = (vault: string, ...args: string[]) => gitText(vault, args)
const gitHasHead = (vault: string) => {
  try { git(vault, 'rev-parse', '--verify', 'HEAD'); return true } catch { return false }
}

// Area 3 finding 3: a conflict no sync produced (here an in-app save that could not be merged
// with an outside edit, `local-save:`) resolves from the Sync panel's conflict inbox through the
// Mac helper's ConflictResolutionService with a save commit. It used to take the id's prefix as
// a paired device, look for that device's merge, fail and roll back, so only Discard (which
// deletes the unsaved version) worked.
test('Sync → Conflict Inbox keeps the unsaved in-app version of a local-save conflict and commits it', async () => {
  let app = await launchPoutine({ vault: 'seeded' })
  const vault = app.vaultPath!
  // The vault-open snapshot commits the seeded vault on first use, after the window is up. Closing
  // before it lands leaves a repository with no commit (HEAD unknown), so wait for the commit itself.
  await expect.poll(() => existsSync(join(vault, '.git')) && gitHasHead(vault), { timeout: 60_000 }).toBe(true)
  await app.close()

  const objectPath = 'task/task_demo_order_seeds.toml'
  const disk = readFileSync(join(vault, objectPath), 'utf8')
  const inApp = disk.replace(/^name = ".*"$/mu, 'name = "Order seeds (the unsaved in-app edit)"')
  expect(inApp).not.toBe(disk)
  // The conflict the app records for that save, built by the app's own writer (since
  // SY1, a whole-object record carries each side's blob; one without them is stale).
  const conflict = await localSaveConflictFiles({ kind: 'task', objectId: 'task_demo_order_seeds', relativePath: objectPath, diskContent: disk, localContent: inApp })
  mkdirSync(join(vault, '.poutine/sync/conflicts'), { recursive: true })
  writeFileSync(join(vault, conflict.conflictCopyPath), `${JSON.stringify(conflict.record, null, 2)}\n`)
  writeFileSync(join(vault, conflictInboxRelativePath), `${JSON.stringify([conflict.entry], null, 2)}\n`)
  const headBefore = git(vault, 'rev-parse', 'HEAD')

  app = await launchPoutine({ vault: 'seeded', root: app.root })
  try {
    // The vault holds the seeded conflict, so the sidebar button carries its count badge, whose accessible text joins the name ("Sync 1 sync conflict needs attention").
    await app.page.getByRole('button', { name: /^Sync\s*1 sync conflict needs attention$/u }).click()
    const inbox = app.page.getByRole('heading', { name: /Conflict Inbox/ })
    await expect(inbox).toBeVisible({ timeout: 20_000 })
    await expect(app.page.getByText(objectPath).first()).toBeVisible({ timeout: 20_000 })
    await app.page.getByRole('button', { name: 'Resolve', exact: true }).first().click()
    const dialog = app.page.getByRole('dialog', { name: `Resolve ${objectPath}` })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('radio').nth(1).check()
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(dialog).toHaveCount(0, { timeout: 30_000 })

    await expect.poll(() => readFileSync(join(vault, objectPath), 'utf8'), { timeout: 30_000 }).toBe(inApp)
    await expect.poll(() => git(vault, 'show', `HEAD:${objectPath}`), { timeout: 30_000 }).toBe(inApp.trimEnd())
    expect(git(vault, 'rev-parse', 'HEAD')).not.toBe(headBefore)
    expect(JSON.parse(readFileSync(join(vault, conflictInboxRelativePath), 'utf8'))).toEqual([])
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
