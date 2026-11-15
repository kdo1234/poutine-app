import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { clickSidebar } from './ux-audit/surfaces'
import { clickListRowTitle, launchWithControlSocket, realProfileWrites, removeTempRoot, testControl } from './electronHarness'

// CFG-fix-5 item 7: Merge through the real app. Two people and two tasks are selected in their lists, merged from the
// context menu, and the files are read: one survives per pair, holds the other's id and the union of the list fields.
const stamp = '2026-01-01T00:00:00.000Z'
const personToml = (id: string, first: string, email: string, phone: string) => `format = "poutine.person.v1"
id = "${id}"
createdAt = ${stamp}
updatedAt = ${stamp}
pinned = false
archived = false
firstName = "${first}"
lastName = "Sample"
favorite = false
emails = ["${email}"]
primaryEmail = "${email}"
phones = ["${phone}"]
`
const taskToml = (id: string, name: string, assignee: string, tag: string) => `format = "poutine.task.v1"
id = "${id}"
createdAt = ${stamp}
updatedAt = ${stamp}
pinned = false
archived = false
name = "${name}"
sequence = 0
status = "open"
assignees = ["${assignee}"]
urgent = false
tags = ["${tag}"]
`

test('merging two people and two tasks keeps one file each with the union of both', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vault = join(root, 'vault')
  for (const folder of ['person', 'task']) mkdirSync(join(vault, folder), { recursive: true })
  writeFileSync(join(vault, 'person', 'person_mergea01.toml'), personToml('person_mergea01', 'Mergea', 'a@example.com', '111'))
  writeFileSync(join(vault, 'person', 'person_mergeb02.toml'), personToml('person_mergeb02', 'Mergeb', 'b@example.com', '222'))
  writeFileSync(join(vault, 'task', 'task_mergea01.toml'), taskToml('task_mergea01', 'Mergetask one', 'person_mergea01', 'alpha'))
  writeFileSync(join(vault, 'task', 'task_mergeb02.toml'), taskToml('task_mergeb02', 'Mergetask two', 'person_mergeb02', 'beta'))
  const { app, socket } = await launchWithControlSocket({ root })
  try {
    const { page } = app
    const merge = async (section: string, first: RegExp, second: RegExp, keep: string) => {
      await clickSidebar(page, section)
      // The person panel opened by the first merge lists the same tasks: scope every row to the list's own panel.
      const list = page.getByRole('tabpanel', { name: section, exact: true })
      const row = (name: RegExp) => list.getByRole('button', { name }).and(page.locator('.dock-row')).first()
      await list.getByRole('button', { name: 'Select', exact: true }).click()
      await clickListRowTitle(row(first))
      await clickListRowTitle(row(second))
      // The one native confirm: its buttons are the titles, and the one picked survives.
      await clickListRowTitle(row(second), { button: 'right' })
      await testControl(socket, 'native-dialog.answer-message-box', { button: keep })
      await page.getByRole('menu').getByRole('menuitem', { name: 'Merge' }).click()
    }
    await merge('People', /^Mergea Sample/u, /^Mergeb Sample/u, 'Mergeb Sample')
    await expect.poll(() => readdirSync(join(vault, 'person')).filter((file) => file.startsWith('person_merge')).length, { timeout: 15_000 }).toBe(1)
    const person = readFileSync(join(vault, 'person', readdirSync(join(vault, 'person')).find((file) => file.startsWith('person_merge'))!), 'utf8')
    expect(person).toMatch(/emails = \[.*a@example\.com.*b@example\.com.*\]|emails = \[.*b@example\.com.*a@example\.com.*\]/u)
    expect(person).toContain('111')
    expect(person).toContain('222')
    expect(person).toMatch(/mergedIds = \["person_mergea01"\]/u)
    expect(readdirSync(join(vault, 'person')).filter((file) => file.startsWith('person_merge'))).toEqual(['person_mergeb02.toml'])

    await merge('Tasks', /^Mergetask one/u, /^Mergetask two/u, 'Mergetask two')
    await expect.poll(() => readdirSync(join(vault, 'task')).filter((file) => file.startsWith('task_merge')).length, { timeout: 15_000 }).toBe(1)
    const task = readFileSync(join(vault, 'task', readdirSync(join(vault, 'task')).find((file) => file.startsWith('task_merge'))!), 'utf8')
    expect(task).toMatch(/tags = \[.*alpha.*beta.*\]|tags = \[.*beta.*alpha.*\]/u)
    expect(task).toContain('name = "Mergetask two; Mergetask one"')
    expect(readdirSync(join(vault, 'task')).filter((file) => file.startsWith('task_merge'))).toEqual(['task_mergeb02.toml'])
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})
