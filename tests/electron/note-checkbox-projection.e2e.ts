import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedDemoVault } from '../../scripts/lib/demoVault.mjs'
import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'

let app: PoutineApp
let notePath: string

// The note is in the vault before the app starts: only Poutine writes the vault while it runs
// (STORE-9), so a file written on disk behind a running app is never noticed.
test.beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vaultPath = join(root, 'vault')
  mkdirSync(vaultPath, { recursive: true })
  seedDemoVault(vaultPath)
  notePath = writeProjectionNote(vaultPath)
  app = await launchPoutine({ vault: 'seeded', root })
})

test.afterEach(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// A note that is not open still gets its linked checkbox ticked when the task
// is completed elsewhere (task wins), and keeps its own line endings/bullets.
function writeProjectionNote(vaultPath: string) {
  const notePath = join(vaultPath, 'note', 'note_e2e_projection.md')
  writeFileSync(notePath, [
    '+++',
    'format = "poutine.note.v1"',
    'id = "note_e2e_projection"',
    'createdAt = 2026-09-06T09:00:00.000Z',
    'updatedAt = 2026-09-06T09:00:00.000Z',
    'pinned = false',
    'archived = false',
    'sequence = 0',
    'people = []',
    'sourceQuoteText = ""',
    '+++',
    '# Release prep',
    '',
    '- [ ] [Collect changelog entries](poutine://object/task_demo_changelog)',
    '- [ ] Draft the announcement',
    '',
  ].join('\r\n'))
  return notePath
}

test('completing a task ticks its checkbox in a closed note that links it', async () => {
  const { page } = app

  // Wait until the boot has indexed the note (it shows up in Notes).
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Release prep/u })).toBeVisible({ timeout: 15_000 })

  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.getByRole('button', { name: /^Collect changelog entries/u }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Done', exact: true }).click()

  await expect.poll(() => readFileSync(notePath, 'utf8'), { timeout: 15_000 })
    .toContain('- [x] [Collect changelog entries](poutine://object/task_demo_changelog)\r\n- [ ] Draft the announcement')
  expect(readFileSync(notePath, 'utf8').replace(/\r\n/gu, '')).not.toContain('\n')
})
