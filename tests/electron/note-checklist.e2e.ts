import { expect, test } from './electronTest'
import { launchPoutine, openListRow, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'
import { findVaultFile } from './vaultFiles'

let app: PoutineApp

test.beforeEach(async () => {
  app = await launchPoutine({ vault: 'seeded' })
})

test.afterEach(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

/** The seeded "Launch checklist" note, open in the editor. */
async function openLaunchChecklist() {
  const { page } = app
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  await openListRow(page, 'Launch checklist')
  return { page, editor: page.getByRole('textbox', { name: 'Note body' }) }
}

const launchChecklistFile = () => findVaultFile(app.vaultPath!, 'note', /Launch checklist/u)?.text ?? ''

// GFM allows `-` or `*` bullets for task-list items; the rich editor exports `*`.
test('a new note with a typed checklist is saved as Markdown task-list items', async () => {
  const { page } = app
  await page.getByRole('button', { name: 'Create note from sidebar' }).click()
  const editor = page.getByRole('textbox', { name: 'Note body' })
  await editor.click()
  await page.keyboard.type('Groceries')
  await page.keyboard.press('Enter')
  // The checklist input rule turns "- [ ] " into a real checkbox item.
  await page.keyboard.type('- [ ] Buy milk')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Buy eggs')

  await expect(editor.getByRole('checkbox', { name: 'Buy milk' })).toBeVisible()
  await expect(editor.getByRole('checkbox', { name: 'Buy eggs' })).toBeVisible()
  await expect(editor).not.toContainText('[ ]')

  await expect.poll(() => findVaultFile(app.vaultPath!, 'note', /Groceries/u)?.text ?? '', { timeout: 15_000 })
    .toMatch(/^[-*] \[ \] Buy milk\n[-*] \[ \] Buy eggs$/mu)
})

test('ticking a checklist item in the editor persists [x] to the note file', async () => {
  const { editor } = await openLaunchChecklist()
  const item = editor.getByRole('checkbox', { name: 'Final QA pass' })
  await expect(item).not.toBeChecked()
  // Lexical toggles a check-list item when the click lands on its box (the ::before
  // marker at the item's left edge), not on the text.
  await item.click({ position: { x: 6, y: 10 } })
  await expect(item).toBeChecked()

  await expect.poll(launchChecklistFile, { timeout: 15_000 }).toMatch(/^[-*] \[x\] Final QA pass$/mu)
})

// TIN2: the right-click Promote menu is a styled, clickable context menu; TIN1: ticking the
// promoted line completes its task through the note-index owner (not an editor-only diff).
test('right-click Promote to task links the line, and ticking it completes the task file', async () => {
  const { page, editor } = await openLaunchChecklist()
  await editor.getByRole('checkbox', { name: 'Final QA pass' }).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Checklist item actions' })
  await expect(menu).toBeVisible()
  // The shared context-menu style (not bare text under the editor).
  expect(await menu.evaluate((element) => getComputedStyle(element).zIndex)).not.toBe('auto')
  await menu.getByRole('menuitem', { name: 'Promote to task' }).click()
  await expect(menu).toBeHidden()

  await expect.poll(launchChecklistFile, { timeout: 15_000 }).toMatch(/^[-*] \[ \] \[Final QA pass\]\(poutine:\/\/object\/task_[a-z0-9_]+\)$/mu)
  const taskId = /poutine:\/\/object\/(task_[a-z0-9_]+)\)/u.exec(launchChecklistFile())![1]
  const taskFile = () => findVaultFile(app.vaultPath!, 'task', new RegExp(`id = "${taskId}"`, 'u'))?.text ?? ''
  await expect.poll(taskFile, { timeout: 15_000 }).toMatch(/^status = "new"$/mu)

  const linked = editor.getByRole('checkbox', { name: 'Final QA pass' })
  await linked.click({ position: { x: 6, y: 10 } })
  await expect(linked).toBeChecked()
  await expect.poll(taskFile, { timeout: 20_000 }).toMatch(/^status = "done"$/mu)
})
