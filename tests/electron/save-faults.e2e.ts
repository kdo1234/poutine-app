import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { chaosSeeds } from '../../src/test/chaosTesting'
import { seededRandom } from '../../src/domain/seededRandom'
import { killAppNow } from './appRegistry'
import { expect, test } from './electronTest'
import { hardenedGitEnv } from '../../electron/gitCommand'
import { deviceIndexRows, launchPoutine, openListRow, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'
import { gitBin } from '../../scripts/lib/gitBin.mjs'

// Chaos / fault injection against the real desktop app (docs/testing-strategy.md
// "Chaos and fault-injection tests"): a kill -9 in the middle of typing, a git
// commit killed mid-way (its index.lock left behind), and a note that turns
// read-only under the app. After each: nothing typed before the last save is lost,
// every vault file is complete, the index matches the files, the user saw a clear
// error, and saving and history continue once the fault clears.

// A forward slash: git names a file in a commit (HEAD:note/...) only that way, on Windows too.
const noteFile = 'note/note_demo_garden_ideas.md'
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function git(vault: string, ...args: string[]) {
  return spawnSync(gitBin, args, { cwd: vault, encoding: 'utf8', env: hardenedGitEnv(process.env) }).stdout.trim()
}

async function openGardenNote(app: PoutineApp) {
  const { page } = app
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  await openListRow(page, 'Garden ideas')
  const editor = page.getByRole('region', { name: 'Garden ideas' }).getByRole('textbox', { name: 'Note body' })
  await expect(editor).toContainText('Marigolds')
  return editor
}

async function typeAtEndOfMarigolds(app: PoutineApp, text: string) {
  const editor = await openGardenNote(app)
  await editor.getByText('Marigolds').click()
  await app.page.keyboard.press('End')
  await app.page.keyboard.type(text)
}

/** Ids in `<kind>/` files vs ids in the device index's `<kind>` table (the desktop's only index). */
function indexedIdsMatchFiles(app: PoutineApp, vault: string, kinds: readonly string[]) {
  for (const kind of kinds) {
    const dir = join(vault, kind)
    const fileIds = (existsSync(dir) ? readdirSync(dir) : [])
      .filter((name) => name.endsWith('.toml') || name.endsWith('.md'))
      .map((name) => name.replace(/\.(?:toml|md)$/u, ''))
      .sort()
    const indexed = (deviceIndexRows(app, `SELECT id FROM "${kind}" ORDER BY id`) ?? []).map((row) => String(row.id)).sort()
    expect(indexed, `${kind}: index == files`).toEqual(fileIds)
  }
}

/** Every object file is complete: TOML parses, a note has its whole TOML frontmatter. */
function assertVaultFilesComplete(vault: string) {
  for (const kind of ['task', 'project', 'person', 'routine']) {
    const dir = join(vault, kind)
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.toml'))) {
      expect(() => parseToml(readFileSync(join(dir, name), 'utf8')), `${kind}/${name}`).not.toThrow()
    }
  }
  for (const name of readdirSync(join(vault, 'note')).filter((file) => file.endsWith('.md'))) {
    const frontmatter = /^\+\+\+\n([\s\S]*?)\n\+\+\+\n/u.exec(readFileSync(join(vault, 'note', name), 'utf8'))
    expect(frontmatter, `note/${name} has its frontmatter`).not.toBeNull()
    expect(() => parseToml(frontmatter?.[1] ?? ''), `note/${name}`).not.toThrow()
  }
}

test('kill -9 while typing: every file is complete, the index matches the files, saving and history continue', async () => {
  test.setTimeout(240_000)
  for (const seed of chaosSeeds('e2e.save.kill9', { seeds: [21], deepSeeds: 4 })) {
    const random = seededRandom(seed)
    let app = await launchPoutine({ vault: 'seeded' })
    const vault = app.vaultPath!
    const notePath = join(vault, noteFile)
    try {
      await typeAtEndOfMarigolds(app, ' and')
      // Keep typing (each pause lets an autosave start) and kill the whole app mid-way.
      const typing = (async () => {
        for (let word = 0; word < 400; word += 1) await app.page.keyboard.type(` w${word}`, { delay: random.int(0, 30) })
      })().catch(() => undefined)
      await delay(random.int(400, 4_000))
      killAppNow(app.pid)
      await typing
    } finally {
      await app.close()
    }
    const afterKill = readFileSync(notePath, 'utf8')
    expect(afterKill, `seed ${seed}`).toContain('south fence')
    assertVaultFilesComplete(vault)

    app = await launchPoutine({ vault: 'seeded', root: app.root })
    try {
      const editor = await openGardenNote(app)
      // What was on disk at the kill is what the app shows — nothing half-saved.
      const lastWord = /( w\d+)+/u.exec(afterKill)?.[0].trim().split(' ').pop()
      if (lastWord) await expect(editor).toContainText(lastWord)
      await expect.poll(() => existsSync(join(vault, '.poutine', 'tmp')) ? readdirSync(join(vault, '.poutine', 'tmp')) : []).toEqual([])
      await editor.getByText('Marigolds').click()
      await app.page.keyboard.press('End')
      await app.page.keyboard.type(' after restart')
      await expect.poll(() => readFileSync(notePath, 'utf8'), { timeout: 15_000 }).toContain('after restart')
      // History continues: the edit made after the restart is committed.
      await expect.poll(() => git(vault, 'show', 'HEAD:' + noteFile), { timeout: 20_000 }).toContain('after restart')
      expect(existsSync(join(vault, '.git', 'index.lock'))).toBe(false)
    } finally {
      await app.close()
    }
    assertVaultFilesComplete(vault)
    indexedIdsMatchFiles(app, vault, ['task', 'note', 'project', 'person'])
    expect(git(vault, 'fsck', '--no-dangling')).not.toMatch(/error|broken|missing/iu)
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})

test('a git commit killed mid-way (index.lock left behind) does not stop later edits from being committed', async () => {
  let app = await launchPoutine({ vault: 'seeded' })
  const vault = app.vaultPath!
  try {
    await openGardenNote(app)
  } finally {
    await app.close()
  }
  // What a kill -9 during `git commit` leaves: an index.lock nobody will remove.
  const lock = join(vault, '.git', 'index.lock')
  writeFileSync(lock, '')
  const killedAt = new Date(Date.now() - 60_000)
  utimesSync(lock, killedAt, killedAt)

  app = await launchPoutine({ vault: 'seeded', root: app.root })
  try {
    await typeAtEndOfMarigolds(app, ' and borage')
    await expect.poll(() => readFileSync(join(vault, noteFile), 'utf8'), { timeout: 15_000 }).toContain('and borage')
    await expect.poll(() => git(vault, 'show', 'HEAD:' + noteFile), { timeout: 20_000 }).toContain('and borage')
    expect(existsSync(lock)).toBe(false)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

test('a note that turns read-only under the app: a clear error, nothing lost, and it saves once writable again', async () => {
  const app = await launchPoutine({ vault: 'seeded' })
  const vault = app.vaultPath!
  const notePath = join(vault, noteFile)
  try {
    const before = readFileSync(notePath, 'utf8')
    await openGardenNote(app)
    chmodSync(notePath, 0o444)
    await typeAtEndOfMarigolds(app, ' and sage')
    const tray = app.page.locator('.vault-error-tray')
    await expect(tray).toContainText('Poutine is not allowed to write this file', { timeout: 15_000 })
    // The system's own code for a write to a read-only file.
    await expect(tray).toContainText(process.platform === 'win32' ? '(EPERM)' : '(EACCES)')
    await expect(tray).not.toContainText('Error invoking remote method')
    expect(readFileSync(notePath, 'utf8')).toBe(before)

    chmodSync(notePath, 0o644)
    await app.page.keyboard.type(' too')
    await expect.poll(() => readFileSync(notePath, 'utf8'), { timeout: 15_000 }).toContain('Marigolds and sage too')
  } finally {
    try { chmodSync(notePath, 0o644) } catch { /* removed */ }
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
