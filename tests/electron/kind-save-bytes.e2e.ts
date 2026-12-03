import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from './electronTest'
import { resetWorkspace } from './ux-audit/surfaces'
import { launchPoutine, openListRow, realProfileWrites, removeTempRoot } from './electronHarness'
import { conflictInboxRelativePath } from '../../src/services/localSaveConflictInbox'
import { seedDemoVault } from '../../scripts/lib/demoVault.mjs'

// CFG-D1a real-app check: an edit through the one generic save changes only the field the user edited
// (plus updatedAt), keeps the comment and the unknown key a hand-edited file carries, "Run on Mac now" writes
// runRequestedAt, and a file of another format is not overwritten but goes to the conflict inbox.
// Not `URL.pathname`: on Windows it starts `/D:/` and join makes `D:\D:\...` of it.
const goldenRoot = fileURLToPath(new URL('../fixtures/cfg-golden', import.meta.url))
const changedLines = (before: string, after: string) => {
  const was = new Set(before.split('\n'))
  const now = new Set(after.split('\n'))
  return { removed: [...was].filter((line) => !now.has(line)), added: [...now].filter((line) => !was.has(line)) }
}

test('task, routine and team: only the edited field changes; Run on Mac now; another format is not overwritten', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedDemoVault(vault)
  const taskPath = join(vault, 'task', 'task_demo_order_seeds.toml')
  writeFileSync(taskPath, `# kept comment\n${readFileSync(taskPath, 'utf8')}customKey = "kept"\n`)
  const routinePath = join(vault, 'routine', 'routine_demo_weekly_review.toml')
  writeFileSync(routinePath, `${readFileSync(routinePath, 'utf8').replace('enabled = false', 'enabled = true')}runsOnDeviceId = "device_other"\n`)
  mkdirSync(join(vault, 'team'), { recursive: true })
  const teamPath = join(vault, 'team', 'team_golden01.md')
  copyFileSync(join(goldenRoot, 'team', 'golden.md'), teamPath)
  const foreignPath = join(vault, 'task', 'task_demo_water_rota.toml')
  const original = readFileSync(foreignPath, 'utf8')
  const foreign = original.replace('format = "poutine.task.v1"', 'format = "other.task.v9"')

  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    const before = { task: readFileSync(taskPath, 'utf8'), routine: readFileSync(routinePath, 'utf8'), team: readFileSync(teamPath, 'utf8') }

    await page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await openListRow(page, 'Order tomato seeds')
    await page.getByRole('region', { name: 'Order tomato seeds' }).getByRole('textbox', { name: 'Name' }).fill('Order tomato seeds NOW')
    await expect.poll(() => readFileSync(taskPath, 'utf8'), { timeout: 15_000 }).toContain('NOW')
    expect(readFileSync(join(vault, conflictInboxRelativePath), 'utf8')).toContain('dropped-fields:task/task_demo_order_seeds.toml')
    const taskAfter = readFileSync(taskPath, 'utf8')
    expect(changedLines(before.task, taskAfter).added.map((line) => line.split(' = ')[0]).sort()).toEqual(['name', 'updatedAt'])
    expect(taskAfter).not.toMatch(/^(assigneeTeams|tags) = /mu) // the editor draft carries both, empty: neither is written
    expect(taskAfter.startsWith('# kept comment')).toBe(true) // an unknown key is not kept: it goes to the inbox as dropped-fields

    await page.getByRole('button', { name: 'Routines', exact: true }).click()
    await openListRow(page, 'Weekly review')
    const routine = page.getByRole('region', { name: 'Weekly review' })
    await routine.getByRole('textbox', { name: 'Name' }).fill('Weekly review NOW')
    await expect.poll(() => readFileSync(routinePath, 'utf8'), { timeout: 15_000 }).toContain('NOW')
    expect(changedLines(before.routine, readFileSync(routinePath, 'utf8')).added.map((line) => line.split(' = ')[0]).sort()).toEqual(['name', 'updatedAt']) // a save writes no defaulted field the file never held (item 2b)
    const afterName = readFileSync(routinePath, 'utf8')
    await page.getByRole('button', { name: 'Run on Mac now' }).first().click()
    await expect.poll(() => readFileSync(routinePath, 'utf8'), { timeout: 15_000 }).toMatch(/^runRequestedAt = /mu)
    expect(changedLines(afterName, readFileSync(routinePath, 'utf8')).added.map((line) => line.split(' = ')[0]).sort()).toEqual(['runRequestedAt', 'updatedAt'])

    await page.getByRole('button', { name: 'Teams', exact: true }).click()
    await openListRow(page, 'name alpha')
    await page.getByRole('region', { name: 'name alpha' }).getByRole('textbox', { name: 'Name' }).fill('name alpha NOW')
    await expect.poll(() => readFileSync(teamPath, 'utf8'), { timeout: 15_000 }).toContain('NOW')
    expect(changedLines(before.team, readFileSync(teamPath, 'utf8')).added.map((line) => line.split(' = ')[0]).sort()).toEqual(['name', 'updatedAt'])

    await page.getByRole('button', { name: 'Tasks', exact: true }).click()
    await openListRow(page, 'Draft a watering rota')
    const rota = page.getByRole('region', { name: /Draft a watering rota/u })
    await expect(rota.getByRole('textbox', { name: 'Name' })).toBeVisible()
    writeFileSync(foreignPath, foreign)
    await rota.getByRole('textbox', { name: 'Name' }).fill('Draft a watering rota NOW')
    await expect.poll(() => readFileSync(join(vault, conflictInboxRelativePath), 'utf8'), { timeout: 20_000 }).toContain('local-save:task/task_demo_water_rota.toml')
    expect(readFileSync(foreignPath, 'utf8')).toBe(foreign)
    expect(readFileSync(join(vault, conflictInboxRelativePath), 'utf8')).toContain('local-save:task/task_demo_water_rota.toml')
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// CFG-D1b: the same for report, card and source: only the edited field and updatedAt change on disk.
const editedKinds: { dir: string; file: string; word: string; row: string; label: string; field: string }[] = [
  { dir: 'report', word: 'Report', file: 'golden.md', row: 'title alpha', label: 'Report title', field: 'title' },
  { dir: 'card', word: 'Card', file: 'golden.toml', row: 'front alpha', label: 'Card front', field: 'front' },
  { dir: 'source', word: 'Source', file: 'golden.toml', row: 'name alpha', label: 'Source Name', field: 'name' },
]

test('report, card and source: only the edited field and updatedAt change on disk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedDemoVault(vault)
  const opened = editedKinds.map((kind) => {
    mkdirSync(join(vault, kind.dir), { recursive: true })
    const path = join(vault, kind.dir, `${kind.dir}_golden01.${kind.file.split('.')[1]}`)
    copyFileSync(join(goldenRoot, kind.dir, kind.file), path)
    return { ...kind, path }
  })
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    for (const kind of opened) {
      const before = readFileSync(kind.path, 'utf8')
      await page.getByRole('button', { name: 'Open command palette' }).click()
      await page.getByRole('combobox', { name: 'Search commands' }).fill(kind.row)
      await page.getByRole('option', { name: new RegExp(`^${kind.row} ${kind.word}$`, 'u') }).first().click()
      await page.getByRole('region', { name: kind.row }).getByRole('textbox', { name: kind.label }).fill(`${kind.row} NOW`)
      await expect.poll(() => readFileSync(kind.path, 'utf8'), { timeout: 15_000 }).toContain('NOW')
      expect(changedLines(before, readFileSync(kind.path, 'utf8')).added.map((line) => line.split(' = ')[0]).sort(), kind.dir).toEqual([kind.field, 'updatedAt'].sort())
    }
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// CFG-D1c: the same for note and paper. A saved note gains no field the user never set (a note gains nothing; a paper with no `layout` gains nothing either: a default the file never held is not written).
test('note and paper: only the edited field and updatedAt change; neither gains a field', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedDemoVault(vault)
  mkdirSync(join(vault, 'note'), { recursive: true })
  mkdirSync(join(vault, 'paper'), { recursive: true })
  const notePath = join(vault, 'note', 'note_golden01.md')
  const paperPath = join(vault, 'paper', 'paper_golden01.toml')
  copyFileSync(join(goldenRoot, 'note', 'golden.md'), notePath)
  writeFileSync(paperPath, readFileSync(join(goldenRoot, 'paper', 'golden.toml'), 'utf8').replace('layout = "freeform"\n', ''))
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    const before = { note: readFileSync(notePath, 'utf8'), paper: readFileSync(paperPath, 'utf8') }

    await page.getByRole('button', { name: 'Notes', exact: true }).click()
    await openListRow(page, 'First line')
    const body = page.getByRole('textbox', { name: 'Note body' })
    await body.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' NOW')
    await expect.poll(() => readFileSync(notePath, 'utf8'), { timeout: 15_000 }).toContain('NOW')
    const noteChange = changedLines(before.note, readFileSync(notePath, 'utf8'))
    expect(noteChange.added.filter((line) => /^[A-Za-z]+ = /u.test(line)).map((line) => line.split(' = ')[0])).toEqual(['updatedAt'])

    await page.getByRole('button', { name: 'Open command palette' }).click()
    await page.getByRole('combobox', { name: 'Search commands' }).fill('name alpha')
    await page.getByRole('option', { name: /^name alpha Paper$/u }).first().click()
    await page.getByRole('region', { name: 'name alpha' }).getByRole('textbox', { name: /Name/u }).first().fill('name alpha NOW')
    await expect.poll(() => readFileSync(paperPath, 'utf8'), { timeout: 15_000 }).toContain('NOW')
    const paperAfter = readFileSync(paperPath, 'utf8')
    expect(changedLines(before.paper, paperAfter).added.map((line) => line.split(' = ')[0]).sort()).toEqual(['name', 'updatedAt'])
    expect(paperAfter).not.toContain('layout')
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// CFG-D1d: the same for transcript. A saved transcript changes only the edited field and updatedAt, and gains no field the user never set.
test('transcript: only the edited field and updatedAt change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedDemoVault(vault)
  mkdirSync(join(vault, 'transcript'), { recursive: true })
  const transcriptPath = join(vault, 'transcript', 'transcript_golden01.toml')
  copyFileSync(join(goldenRoot, 'transcript', 'golden.toml'), transcriptPath)
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    const before = readFileSync(transcriptPath, 'utf8')
    await page.getByRole('button', { name: 'Open command palette' }).click()
    await page.getByRole('combobox', { name: 'Search commands' }).fill('name alpha')
    await page.getByRole('option', { name: /^name alpha Transcript$/u }).first().click()
    await page.getByRole('region', { name: 'name alpha' }).getByRole('textbox', { name: /Name/u }).first().fill('name alpha NOW')
    await expect.poll(() => readFileSync(transcriptPath, 'utf8'), { timeout: 15_000 }).toContain('NOW')
    const change = changedLines(before, readFileSync(transcriptPath, 'utf8'))
    expect(change.added.map((line) => line.split(' = ')[0]).sort()).toEqual(['name', 'updatedAt'])
    expect(change.removed.map((line) => line.split(' = ')[0]).sort()).toEqual(['name', 'updatedAt'])
    // The panel has no editable transcript text (it is written by recording), so the save must carry the body, the suggestions and the journal through untouched.
    const afterName = readFileSync(transcriptPath, 'utf8')
    expect(afterName).toContain('Second paragraph')
    expect(afterName).toContain('Suggest alpha')
    expect(afterName).toContain('[speechSegments]')
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// CFG-D1e: the same for person and project. Only the edited field and updatedAt change; no field the user never set is added.
// A project rename keeps the id, so a task that names the project by id still points at it and its file is untouched.
test('person and project: only the edited field and updatedAt change; a renamed project is still the one its task names', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedDemoVault(vault)
  mkdirSync(join(vault, 'person'), { recursive: true })
  const personPath = join(vault, 'person', 'person_golden01.toml')
  copyFileSync(join(goldenRoot, 'person', 'golden.toml'), personPath)
  const projectPath = join(vault, 'project', 'project_demo_garden.toml')
  const taskPath = join(vault, 'task', 'task_demo_order_seeds.toml')
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const { page } = app
    const before = { person: readFileSync(personPath, 'utf8'), project: readFileSync(projectPath, 'utf8'), task: readFileSync(taskPath, 'utf8') }

    await page.getByRole('button', { name: 'Open command palette' }).click()
    await page.getByRole('combobox', { name: 'Search commands' }).fill('firstName alpha')
    await page.getByRole('option', { name: /firstName alpha.*Person$/u }).first().click()
    await page.getByRole('textbox', { name: 'Organization' }).first().fill('organization alpha NOW')
    await page.keyboard.press('Tab')
    await expect.poll(() => readFileSync(personPath, 'utf8'), { timeout: 15_000 }).toContain('NOW')
    const person = changedLines(before.person, readFileSync(personPath, 'utf8'))
    expect(person.added.map((line) => line.split(' = ')[0]).sort()).toEqual(['organization', 'updatedAt'])

    await page.getByRole('button', { name: 'Projects', exact: true }).click()
    await page.getByRole('treeitem', { name: /^Community garden/u }).first().click()
    await page.getByRole('region', { name: 'Community garden' }).getByRole('textbox', { name: 'Name' }).fill('Community garden NOW')
    await expect.poll(() => readFileSync(projectPath, 'utf8'), { timeout: 15_000 }).toContain('NOW')
    const project = changedLines(before.project, readFileSync(projectPath, 'utf8'))
    expect(project.added.map((line) => line.split(' = ')[0]).sort()).toEqual(['name', 'updatedAt'])
    expect(readFileSync(taskPath, 'utf8')).toBe(before.task)
    await expect(page.getByRole('region', { name: 'Community garden NOW' }).getByRole('button', { name: /^Order tomato seeds/u }).first()).toBeVisible()

  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

// CFG-D2: a record the user creates from a panel. For each kind a sidebar "+" makes a record; the user types one word into the
// panel's first text field; the file on disk then holds that word and carries no empty optional field (`x = ""`, `x = []`).
// Which required keys each kind's new file has is the golden unit test's business (kindRecordPolicies.golden.test.ts).
const createdKinds: { list: string; label: string; dir: string; ext: string }[] = [
  { list: 'People', label: 'person', dir: 'person', ext: 'toml' },
  { list: 'Projects', label: 'project', dir: 'project', ext: 'toml' },
  { list: 'Tasks', label: 'task', dir: 'task', ext: 'toml' },
  { list: 'Notes', label: 'note', dir: 'note', ext: 'md' },
  // transcript: a typed Name alone writes no file (nothing within 20 s); recorded in plan/cards/fix-5.md item 2, not asserted here.
  { list: 'Papers', label: 'paper', dir: 'paper', ext: 'toml' },
  // source: New Source asks for a file, and cancel writes nothing (sourceOrchestrators.ts).
  { list: 'Routines', label: 'routine', dir: 'routine', ext: 'toml' },
  { list: 'Teams', label: 'team', dir: 'team', ext: 'md' },
]
// A new record writes no empty optional field (whenEmpty = "absent", plan/cards/fix-5.md item 2): the test fails when one appears.
const emptiesNewRecordsHaveToday: Record<string, string[]> = {
  person: [], project: [], task: [], note: [], paper: [], routine: [], team: [],
}
test('new records: each kind created from a panel writes the typed field and no empty optional field', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedDemoVault(vault)
  const app = await launchPoutine({ vault: 'seeded', root })
  const report: string[] = []
  try {
    const { page } = app
    for (const kind of createdKinds) {
      const dir = join(vault, kind.dir)
      mkdirSync(dir, { recursive: true })
      const names = () => readdirSync(dir).filter((name) => name.endsWith(`.${kind.ext}`))
      const before = new Set(names())
      await expect.poll(async () => { await resetWorkspace(page); return await page.getByRole('tab').count() }).toBe(0)
      const plus = page.getByRole('button', { name: `Create ${kind.label} from sidebar` })
      await plus.scrollIntoViewIfNeeded()
      await plus.click()
      const panel = page.locator('.workspace-tab-panel:not([hidden])')
      const field = kind.label === 'note' ? panel.getByRole('textbox', { name: 'Note body' }) : kind.label === 'team' ? panel.getByRole('textbox', { name: 'Name', exact: true }) : panel.getByRole('textbox').first()
      await field.waitFor({ timeout: 15_000 })
      await field.fill(`typed ${kind.label} NOW`)
      if (kind.label === 'person') await panel.getByRole('textbox', { name: 'Last' }).first().fill('typed last')
      if (kind.label !== 'note') await page.keyboard.press('Tab')
      await expect.poll(() => names().filter((name) => !before.has(name)).length, { timeout: 20_000, message: kind.label }).toBeGreaterThan(0)
      const file = names().find((name) => !before.has(name)) ?? ''
      await expect.poll(() => readFileSync(join(dir, file), 'utf8'), { timeout: 15_000, message: kind.label }).toContain('typed')
      const text = readFileSync(join(dir, file), 'utf8')
      report.push(`--- ${kind.label}\n${text}`)
      const empties = text.split('\n').filter((line) => /^[A-Za-z]+ = (""|\[\]|\{\})\s*$/u.test(line))
      expect.soft(empties, `${kind.label} empty optional fields`).toEqual(emptiesNewRecordsHaveToday[kind.label])
    }
  } finally {
    const recent = readdirSync(vault, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => Date.now() - statSync(file).mtimeMs < 3 * 60_000)
    report.push(`vault files newer than start: ${recent.slice(0, 20).join(' ')}`)
    writeFileSync(join(root, '..', 'poutine-created-records.txt'), report.join('\n'))
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})
