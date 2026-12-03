import { onlyOnOs } from '../support/onOs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, test } from './electronTest'
import { hermeticSettings, launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'
import { clickSidebar } from './ux-audit/surfaces'

// Area 6: the scheduler (recurring tasks) runs for every vault mounted in the window, each
// writing only to its own vault, and the calendar reads the days it shows (a vault with more
// than 200 undated tasks still shows today's task).

const workVaultId = 'vault_e2ework00002'

function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** A task file: its fields in order, strings quoted (a due date is a TOML local date). */
function taskToml(fields: { id: string; name: string; status: string; dueDate?: string; recurrence?: string }) {
  const values: Record<string, string> = {
    format: '"poutine.task.v1"', id: `"${fields.id}"`, createdAt: '2026-09-20T09:00:00.000Z', updatedAt: '2026-09-20T09:00:00.000Z',
    pinned: 'false', archived: 'false', name: `"${fields.name}"`, sequence: '0', status: `"${fields.status}"`, assignees: '[]', urgent: 'false',
    ...(fields.dueDate ? { dueDate: fields.dueDate } : {}), sourceQuoteText: '""', recurrence: `"${fields.recurrence ?? ''}"`,
  }
  return `${Object.entries(values).map(([key, value]) => `${key} = ${value}`).join('\n')}\n`
}

/** The Work vault (a done daily chore due yesterday, a task due today, 210 undated tasks), known to the temp profile. */
function seedWorkVault(root: string, today: string, yesterday: string) {
  const work = join(root, 'work-vault')
  const files: Record<string, string> = {
    'settings/settings.yaml': ['format: poutine.settings.v1', `vaultId: ${workVaultId}`, 'createdAt: "2026-09-01T00:00:00.000Z"', 'name: Work', 'systemPrompt: ""', ''].join('\n'),
    'task/task_e2e_chore01.toml': taskToml({ id: 'task_e2e_chore01', name: 'Water the office plants', status: 'done', dueDate: yesterday, recurrence: 'daily' }),
    'task/task_e2e_today01.toml': taskToml({ id: 'task_e2e_today01', name: 'Ship the work release', status: 'open', dueDate: today }),
  }
  for (let index = 0; index < 210; index += 1) {
    const id = `task_e2e_someday_${String(index).padStart(3, '0')}`
    files[`task/${id}.toml`] = taskToml({ id, name: `Someday task ${index}`, status: 'open' })
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true })
    writeFileSync(join(work, path), text)
  }
  const profileSettings = join(root, 'profile', 'userData', 'settings.json')
  mkdirSync(dirname(profileSettings), { recursive: true })
  writeFileSync(profileSettings, JSON.stringify({ ...hermeticSettings, vaults: { [workVaultId]: { id: workVaultId, name: 'Work', path: work } } }))
  return work
}

test('a vault mounted beside the main one runs its recurring tasks into its own folder, and its calendar shows today past 200 undated tasks', async () => {
  onlyOnOs(test, ['darwin'], 'canRunRoutines is off on this system, so the scheduler for recurring tasks never starts')
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const now = new Date()
  const today = dayKey(now)
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const work = seedWorkVault(root, today, yesterday)
  const successor = `task_e2e_chore01_${today.replaceAll('-', '')}.toml`
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    const vaultName = basename(app.vaultPath!)
    await page.waitForFunction((title) => document.title === title, `${vaultName} — Poutine`)

    const switchVault = async (item: string, exact = false) => {
      await page.getByRole('button', { name: /^Switch vault \(current: /u }).click()
      await page.getByRole('menu', { name: 'Vaults' }).getByRole('menuitem', { name: item, exact }).click()
    }
    await switchVault('Mount “Work” beside')
    await expect.poll(() => page.title()).toBe(`${vaultName} +1 — Poutine`)

    // The Work vault's scheduler (not only the main vault's) creates today's occurrence, in Work.
    await expect.poll(() => existsSync(join(work, 'task', successor)), { timeout: 30_000 }).toBe(true)
    expect(readdirSync(join(app.vaultPath!, 'task')).filter((file) => file.startsWith('task_e2e_chore01'))).toEqual([])

    // Bring Work forward: its calendar's today shows the task due today and the new occurrence.
    await switchVault('Work', true)
    await expect.poll(() => page.title()).toBe('Work +1 — Poutine')
    await clickSidebar(page, 'Calendar')
    const calendar = page.locator('.workspace-tab-panel:not([hidden])').filter({ has: page.locator('.calendar-grid') }).last()
    const todayCell = calendar.locator('.calendar-day:not(.muted)').filter({ has: page.locator('span', { hasText: new RegExp(`^${now.getDate()}$`, 'u') }) })
    await expect(todayCell.locator('small')).toContainText(/task/u)
    await todayCell.click()
    const day = page.locator('.workspace-tab-panel:not([hidden])').filter({ has: page.getByRole('searchbox', { name: 'Search this day' }) }).last()
    await expect(day.getByText('Ship the work release')).toBeVisible()
    await expect(day.getByText('Water the office plants')).toBeVisible()
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})
