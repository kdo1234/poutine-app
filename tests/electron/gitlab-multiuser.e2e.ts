import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './electronTest'
import { launchPoutine, repoRoot, testControl, type PoutineApp } from './electronHarness'
import { allowSpecDial } from '../support/socketGuard'
import { at, at as itemAt } from '../../src/test/at';

// The GitLab multi-user test (docs/gitlab-multi-user-test-plan.md), opt-in: it needs the
// long-lived container of `node scripts/dev/gitlab-multiuser/env.mjs up` and runs only with
// POUTINE_GITLAB_MULTIUSER=1. Three people (ana, ben, cai), each a temporary profile of their own
// (so a device of their own), share seven vaults through the container's GitLab: one vault per
// project, holding both the vault's main and its issues. Nobody pairs with anybody. The phases are
// serial tests over state kept in a folder beside the repo (profiles, vault copies), so one can be rerun.
//
// What a person does to a vault is done through the UI where the UI is what is tested (Remote
// Sync, Open shared vault, the tracker link, Sync now); bulk note and task edits are written as
// files, which the app's next round commits like its own saves.

const runDir = resolve(repoRoot, '..', 'poutine-gitlab-multiuser')
const credentialsPath = join(runDir, 'credentials.json')
const enabled = process.env.POUTINE_GITLAB_MULTIUSER === '1' && existsSync(credentialsPath)
test.skip(!enabled, 'opt-in: POUTINE_GITLAB_MULTIUSER=1 after node scripts/dev/gitlab-multiuser/env.mjs up')
test.describe.configure({ mode: 'serial' })

type Person = 'ana' | 'ben' | 'cai'
type Credentials = { baseUrl: string; members: Record<string, Person[]>; projects: Record<string, { id: number; path: string }>; tokens: Record<Person, string>; users: Record<Person, { id: number }> }
const credentials = (): Credentials => {
  const parsed = JSON.parse(readFileSync(credentialsPath, 'utf8')) as Credentials
  allowSpecDial(parsed.baseUrl) // the local gitlab-ce container the environment script started (socket guard)
  return parsed
}
const vaultFilter = (process.env.POUTINE_MULTIUSER_VAULTS ?? '').split(',').map((name) => name.trim()).filter(Boolean)
const vaultNames = () => Object.keys(credentials().members).filter((name) => vaultFilter.length === 0 || vaultFilter.includes(name))
const creatorOf: Record<string, Person> = { team: 'ana', 'ana-ben': 'ben', 'ben-cai': 'cai', 'ana-cai': 'ana', 'ana-solo': 'ana', 'ben-solo': 'ben', 'cai-solo': 'cai' }

const profileRoot = (person: Person) => join(runDir, 'profiles', person)
const copiesRoot = (person: Person) => join(runDir, 'copies', person)
const copyPath = (person: Person, vault: string) => join(copiesRoot(person), vault)
const remoteUrl = (vault: string) => `${credentials().baseUrl}/poutine-test/${vault}.git`
const findingsPath = join(runDir, 'findings.md')

/** A note file as the app writes it (TOML front matter). */
export function noteFile(id: string, title: string, body: string, at = new Date().toISOString()) {
  return `+++\nformat = "poutine.note.v1"\nid = "${id}"\ncreatedAt = ${at}\nupdatedAt = ${at}\npinned = false\narchived = false\nsequence = 0\npeople = []\nsourceQuoteText = ""\n+++\n# ${title}\n\n${body}\n`
}

/** A task file as the app writes it. */
export function taskFile(id: string, fields: { name: string; status?: string; projectId?: string; urgent?: boolean; dueDate?: string; assignees?: string[] }, at = new Date().toISOString()) {
  return [
    'format = "poutine.task.v1"', `id = "${id}"`, `createdAt = ${at}`, `updatedAt = ${at}`, 'pinned = false', 'archived = false',
    `name = ${JSON.stringify(fields.name)}`, 'sequence = 0', `status = "${fields.status ?? 'new'}"`, `assignees = ${JSON.stringify(fields.assignees ?? [])}`,
    `urgent = ${fields.urgent ? 'true' : 'false'}`, ...(fields.projectId ? [`projectId = "${fields.projectId}"`] : []), 'sourceQuoteText = ""',
    ...(fields.dueDate ? [`dueDate = ${fields.dueDate}`] : []), 'recurrence = ""', '',
  ].join('\n')
}

function finding(round: string, vault: string, text: string) {
  mkdirSync(runDir, { recursive: true })
  writeFileSync(findingsPath, `${existsSync(findingsPath) ? readFileSync(findingsPath, 'utf8') : '# Findings\n\n'}- **${round}** (${vault}): ${text}\n`)
}

type Opened = { app: PoutineApp; socket: string; person: Person }

/** `person`'s own device opening `vaultPath` (or no vault): their profile, kept between phases. */
async function open(person: Person, vaultPath: string | null): Promise<Opened> {
  const root = profileRoot(person)
  mkdirSync(root, { recursive: true })
  const socket = join(root, 'control.sock')
  if (vaultPath) mkdirSync(vaultPath, { recursive: true })
  // A reused profile reopens its window's last vault, which wins over the launch vault (a
  // finding): forget which vault was open (registry and window sessions in session-state.json) so the launch vault
  // opens. The device identity, tokens and each vault's Remote Sync config are other keys and stay.
  const settingsPath = join(root, 'profile', 'userData', 'settings.json')
  if (existsSync(settingsPath)) {
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
    for (const key of ['vaults', 'lastActiveVaultId', 'windows', 'lastFocusedWindowId', 'windowSessions', 'recentVaults']) delete settings[key]
    writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`)
  }
  // The window sessions (each window's vault and tabs) are kept apart from the settings.
  for (const file of ['session-state.json', 'session-state.json.previous']) rmSync(join(root, 'profile', 'userData', file), { force: true })
  const app = await launchPoutine({ vault: vaultPath ? 'empty' : 'none', root, ...(vaultPath ? { vaultPath } : {}), env: { POUTINE_TEST_CONTROL_SOCKET: socket } })
  // Fail at once, never against a remote, when another vault opened: the launch vault must be
  // the active one and set up (a git repository with its settings).
  if (vaultPath) {
    try {
      await expect.poll(() => existsSync(join(vaultPath, '.git')) && existsSync(join(vaultPath, 'settings', 'settings.yaml')), { timeout: 60_000 }).toBe(true)
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as { lastActiveVaultId?: string; vaults?: Record<string, { path?: string }> }
      expect(resolve(settings.vaults?.[settings.lastActiveVaultId ?? '']?.path ?? ''), `${person}'s app opened ${vaultPath}`).toBe(resolve(vaultPath))
    } catch (error) {
      await app.close()
      throw error
    }
  }
  return { app, socket, person }
}

async function remoteSection(page: Page) {
  await page.getByRole('button', { name: 'Sync', exact: true }).click()
  const section = page.locator('.remote-sync-section')
  await section.scrollIntoViewIfNeeded()
  return section
}

async function statusLine(page: Page) {
  return (await page.locator('.remote-sync-section .settings-status-message, .remote-sync-section [aria-live]').allInnerTexts()).join(' | ')
}

/** Remote Sync → Connect with this person's own token, then waits for the first round. */
async function connectRemote(opened: Opened, vault: string) {
  const { page } = opened.app
  const section = await remoteSection(page)
  await section.getByLabel('Remote repository URL').fill(remoteUrl(vault))
  await section.getByLabel('Remote username').fill(opened.person)
  await section.getByLabel('Remote access token').fill(credentials().tokens[opened.person])
  await section.getByRole('button', { name: /^(Re)?[Cc]onnect$/u }).click()
  await expect.poll(() => statusLine(page), { timeout: 120_000 }).toMatch(/Pushed to the remote|Already up to date|Merged changes|Nothing to push|Nothing was pushed|error|refused|Could not/u)
  return statusLine(page)
}

/** Remote Sync → Open shared vault, the folder picked through the control socket. */
async function openShared(opened: Opened, vault: string) {
  const { page } = opened.app
  mkdirSync(copiesRoot(opened.person), { recursive: true })
  await testControl(opened.socket, 'native-dialog.answer-open', { path: copiesRoot(opened.person) })
  const section = await remoteSection(page)
  await section.getByLabel('Remote repository URL').fill(remoteUrl(vault))
  await section.getByLabel('Remote username').fill(opened.person)
  await section.getByLabel('Remote access token').fill(credentials().tokens[opened.person])
  await section.getByRole('button', { name: 'Open shared vault' }).click()
  await expect.poll(() => statusLine(page), { timeout: 180_000 }).toMatch(/Opened the shared vault|Could not open/u)
  return statusLine(page)
}

/** Sync now in the Remote Sync section; the round's status line. */
async function syncNow(opened: Opened) {
  const { page } = opened.app
  const section = await remoteSection(page)
  const before = await statusLine(page)
  await section.getByRole('button', { name: 'Sync now' }).click()
  await expect.poll(async () => { const line = await statusLine(page); return line !== before && !/Syncing with the remote/u.test(line) ? line : '' }, { timeout: 180_000 }).not.toBe('')
  return statusLine(page)
}

test('phase 1: each vault\'s creator makes it and connects it; every other member opens it as a shared vault', async () => {
  test.setTimeout(60 * 60_000)
  for (const vault of vaultNames()) {
    const creator = itemAt(creatorOf, vault)
    // Rerun-safe: a vault every member already holds is set up.
    if (at(credentials().members, vault).every((member) => existsSync(join(copyPath(member, vault), 'settings', 'settings.yaml')) && existsSync(join(copyPath(member, vault), '.git')))) continue
    const opened = await open(creator, copyPath(creator, vault))
    try {
      // The creator's first note, so the vault has something to share.
      const id = `note_${vault.replace(/-/gu, '')}seed`
      mkdirSync(join(copyPath(creator, vault), 'note'), { recursive: true })
      writeFileSync(join(copyPath(creator, vault), 'note', `${id}.md`), noteFile(id, `Welcome to ${vault}`, `Created by ${creator}.`))
      const line = await connectRemote(opened, vault)
      if (!/Pushed to the remote|Already up to date|Nothing to push/u.test(line)) finding('phase 1', vault, `${creator}'s Connect: ${line}`)
    } finally {
      await opened.app.close()
    }
    for (const member of at(credentials().members, vault).filter((name) => name !== creator)) {
      // The member has some vault of their own open (the Sync panel needs one).
      const shared = await open(member, copyPath(member, '_home'))
      try {
        const line = await openShared(shared, vault)
        if (!/Opened the shared vault/u.test(line)) finding('phase 1', vault, `${member}'s Open shared vault: ${line}`)
      } finally {
        await shared.app.close()
      }
      expect(existsSync(join(copyPath(member, vault), 'settings', 'settings.yaml')), `${member} has ${vault}`).toBe(true)
      expect(readdirSync(join(copyPath(member, vault), 'note')).some((name) => name.includes('seed'))).toBe(true)
    }
  }
})

// ---------------------------------------------------------------------------------------------
// Shared steps for the later phases

const gitlabApi = async <T>(person: Person, path: string, init: { method?: string; body?: Record<string, unknown> } = {}): Promise<T> => {
  const response = await fetch(`${credentials().baseUrl}/api/v4${path}`, {
    method: init.method ?? 'GET',
    headers: { 'PRIVATE-TOKEN': credentials().tokens[person], 'Content-Type': 'application/json' },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  })
  if (!response.ok) throw new Error(`GitLab ${init.method ?? 'GET'} ${path} as ${person}: HTTP ${response.status} ${await response.text()}`)
  return response.json() as Promise<T>
}

/** The Poutine project a vault's tracker link mirrors (from its synced links file), or ''. */
function linkedProject(person: Person, vault: string): string {
  const file = join(copyPath(person, vault), 'settings', 'tracker-mirror.json')
  if (!existsSync(file)) return ''
  const links = (JSON.parse(readFileSync(file, 'utf8')) as { links?: Array<{ poutineProjectId: string }> }).links ?? []
  return links[0]?.poutineProjectId ?? ''
}

async function trackerSection(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const section = page.getByRole('region', { name: 'Tracker mirror' })
  await section.scrollIntoViewIfNeeded()
  return section
}

/** The tracker row's "Sync now" (when this device has its token); the row's text after it. */
async function trackerSyncNow(opened: Opened) {
  const section = await trackerSection(opened.app.page)
  const row = section.getByRole('listitem').first()
  if (await row.count() === 0) return 'no tracker link'
  const button = row.getByRole('button', { name: 'Sync now' })
  if (await button.count() === 0) return (await row.innerText()).replace(/\s+/gu, ' ')
  await button.click()
  await expect(row.getByRole('button', { name: 'Sync now' })).toBeEnabled({ timeout: 120_000 })
  return (await row.innerText()).replace(/\s+/gu, ' ')
}

/** One person's visit to one vault: `act` changes it, then both syncs run. */
async function visit(person: Person, vault: string, round: string, act: (root: string) => void | Promise<void>) {
  const opened = await open(person, copyPath(person, vault))
  try {
    await act(copyPath(person, vault))
    const remote = await syncNow(opened)
    if (/error|refused|Could not|moved backwards/u.test(remote)) finding(round, vault, `${person}'s Remote Sync: ${remote}`)
    const tracker = await trackerSyncNow(opened)
    if (/Error|refused|failed|Another Poutine window|first\./u.test(tracker)) finding(round, vault, `${person}'s tracker sync: ${tracker}`)
    const second = await syncNow(opened)
    if (/error|refused|Could not/u.test(second)) finding(round, vault, `${person}'s second Remote Sync: ${second}`)
  } finally {
    await opened.app.close()
  }
}

/** Every member syncs once more, then the checker reads copies, git and GitLab. */
async function settleAndCheck(round: string) {
  for (let pass = 0; pass < 2; pass += 1) {
    for (const vault of vaultNames()) for (const member of itemAt(credentials().members, vault)) await visit(member, vault, `${round} settle`, () => {})
  }
  const copies = Object.fromEntries(vaultNames().map((vault) => [vault, at(credentials().members, vault).map((member) => copyPath(member, vault))]))
  const copiesFile = join(runDir, 'copies.json')
  writeFileSync(copiesFile, `${JSON.stringify(copies, null, 2)}\n`)
  const report = join(runDir, `report-${round.replace(/\W+/gu, '-')}.json`)
  const { spawnSync } = await import('node:child_process')
  const result = spawnSync(process.execPath, [join(repoRoot, 'scripts/dev/gitlab-multiuser/check.mjs'), '--copies', copiesFile, '--report', report], { encoding: 'utf8' })
  const problems = (JSON.parse(readFileSync(report, 'utf8')) as { problems: Array<{ check: string; vault: string; detail: string }> }).problems
  for (const problem of problems) finding(round, problem.vault, `checker ${problem.check}: ${problem.detail}`)
  return { problems, output: result.stdout }
}

const stamp = () => new Date().toISOString().replace(/\D/gu, '').slice(2, 14)

test('phase 1b: each creator links the vault\'s issues; every other member saves their own token', async () => {
  test.setTimeout(60 * 60_000)
  for (const vault of vaultNames()) {
    const creator = itemAt(creatorOf, vault)
    const opened = await open(creator, copyPath(creator, vault))
    try {
      const section = await trackerSection(opened.app.page)
      // Rerun-safe: a vault that already has its link keeps it.
      if (!linkedProject(creator, vault)) {
        await section.getByRole('button', { name: 'Add link' }).click()
        // Decision 8: the link starts from the vault's own remote.
        await expect(section.getByLabel('Tracker project')).toHaveValue(new RegExp(`poutine-test/${vault}$`, 'u'))
        const project = section.getByLabel('Poutine project')
        const values = await project.locator('option').evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value).filter(Boolean))
        if (values.length === 0) throw new Error(`${vault} has no Poutine project to link`)
        await project.selectOption(at(values, 0))
        await section.getByLabel('Access token').fill(credentials().tokens[creator])
        await section.getByRole('button', { name: 'Save link' }).click()
        await expect(section.getByRole('listitem').first()).toContainText(/Up to date|Not run yet|Error/u, { timeout: 120_000 })
        const row = await section.getByRole('listitem').first().innerText()
        if (/Error/u.test(row)) finding('phase 1b', vault, `${creator}'s new link: ${row.replace(/\s+/gu, ' ')}`)
      }
      await syncNow(opened)
    } finally {
      await opened.app.close()
    }
    for (const member of at(credentials().members, vault).filter((name) => name !== creator)) {
      const visitor = await open(member, copyPath(member, vault))
      try {
        await syncNow(visitor)
        const section = await trackerSection(visitor.app.page)
        const row = section.getByRole('listitem').first()
        // A token is kept per GitLab host, so a member who saved one for another vault on this
        // server mirrors this link with it already; only a member without one is asked.
        await expect(row).toContainText(/Needs your token|Not run yet|Up to date|Error/u, { timeout: 30_000 })
        if ((await row.innerText()).includes('Needs your token')) {
          await row.getByLabel('Access token').fill(credentials().tokens[member])
          await row.getByRole('button', { name: /Save Token/u }).click()
          await expect(row).not.toContainText('Needs your token', { timeout: 30_000 })
        }
      } finally {
        await visitor.app.close()
      }
    }
  }
})

for (const round of [1, 2, 3]) {
  test(`phase 2 round ${round}: each member adds and changes notes and tasks in each vault, and GitLab users edit issues`, async () => {
    test.setTimeout(90 * 60_000)
    for (const vault of vaultNames()) {
      for (const member of itemAt(credentials().members, vault)) {
        await visit(member, vault, `phase 2 round ${round}`, (root) => {
          const tag = `${member}${round}${stamp()}`
          const project = linkedProject(member, vault)
          mkdirSync(join(root, 'note'), { recursive: true })
          mkdirSync(join(root, 'task'), { recursive: true })
          writeFileSync(join(root, 'note', `note_${tag}.md`), noteFile(`note_${tag}`, `${member}'s note, round ${round}`, `Written by ${member} in ${vault}.`))
          writeFileSync(join(root, 'task', `task_${tag}.toml`), taskFile(`task_${tag}`, { name: `${member}'s task, round ${round}`, status: 'open', urgent: round === 2, dueDate: '2026-12-01', ...(project ? { projectId: project } : {}) }))
          // Change an earlier task of this person: done in round 2, reopened in round 3.
          const earlier = readdirSync(join(root, 'task')).find((name) => name.startsWith(`task_${member}${round - 1}`))
          if (earlier) {
            const path = join(root, 'task', earlier)
            writeFileSync(path, readFileSync(path, 'utf8').replace(/^status = "[a-z]+"$/mu, `status = "${round === 2 ? 'done' : 'open'}"`).replace(/^updatedAt = .*$/mu, `updatedAt = ${new Date().toISOString()}`))
          }
        })
      }
      // On GitLab: a member creates an issue, and edits the newest one.
      const member = itemAt(at(credentials().members, vault), round % at(credentials().members, vault).length)
      const projectId = at(credentials().projects, vault).id
      await gitlabApi(member, `/projects/${projectId}/issues`, { method: 'POST', body: { title: `${member}'s GitLab issue, round ${round}`, due_date: '2026-12-15' } })
      const issues = await gitlabApi<Array<{ iid: number }>>(member, `/projects/${projectId}/issues?scope=all&per_page=5&order_by=created_at`)
      if (issues[1]) await gitlabApi(member, `/projects/${projectId}/issues/${issues[1].iid}`, { method: 'PUT', body: { title: `Renamed on GitLab by ${member}, round ${round}` } })
    }
    const { problems } = await settleAndCheck(`phase 2 round ${round}`)
    expect.soft(problems, 'checker problems after the round').toEqual([])
  })
}

test('phase 3: everyone in team edits before anyone syncs, then all push at once', async () => {
  test.setTimeout(60 * 60_000)
  const vault = 'team'
  if (!vaultNames().includes(vault)) test.skip()
  const members = at(credentials().members, vault)
  const shared = 'note_teamshared'
  const sharedTask = `task_teamshared${stamp()}`
  // Seed one note and one task everyone then edits.
  await visit('ana', vault, 'phase 3 seed', (root) => {
    writeFileSync(join(root, 'note', `${shared}.md`), noteFile(shared, 'Shared note', 'line one\nline two\nline three'))
    writeFileSync(join(root, 'task', `${sharedTask}.toml`), taskFile(sharedTask, { name: 'Shared task', projectId: linkedProject('ana', vault) }))
  })
  for (const member of members) await visit(member, vault, 'phase 3 fetch', () => {})
  const apps = await Promise.all(members.map((member) => open(member, copyPath(member, vault))))
  try {
    // Different lines of one note, different fields of one task, and a burst of new notes each.
    members.forEach((member, index) => {
      const root = copyPath(member, vault)
      const notePath = join(root, 'note', `${shared}.md`)
      const lines = readFileSync(notePath, 'utf8').split('\n')
      const at = lines.findIndex((line) => line === ['line one', 'line two', 'line three'][index])
      if (at >= 0) lines[at] = `${lines[at]} (edited by ${member})`
      writeFileSync(notePath, lines.join('\n'))
      const taskPath = join(root, 'task', `${sharedTask}.toml`)
      const field = itemAt([/^name = .*$/mu, /^status = .*$/mu, /^urgent = .*$/mu], index)
      const value = itemAt([`name = "Shared task, renamed by ${member}"`, 'status = "open"', 'urgent = true'], index)
      writeFileSync(taskPath, readFileSync(taskPath, 'utf8').replace(field, value))
      for (let n = 0; n < 15; n += 1) writeFileSync(join(root, 'note', `note_burst${member}${n}.md`), noteFile(`note_burst${member}${n}`, `${member} burst ${n}`, 'burst'))
    })
    const lines = await Promise.all(apps.map((opened) => syncNow(opened)))
    lines.forEach((line, index) => { if (/error|refused|Could not/u.test(line)) finding('phase 3', vault, `${members[index]}'s simultaneous push: ${line}`) })
  } finally {
    await Promise.all(apps.map((opened) => opened.app.close()))
  }
  const { problems } = await settleAndCheck('phase 3')
  for (const member of members) {
    const note = readFileSync(join(copyPath(member, vault), 'note', `${shared}.md`), 'utf8')
    for (const editor of members) expect.soft(note, `${member}'s copy has ${editor}'s line`).toContain(`(edited by ${editor})`)
    const task = readFileSync(join(copyPath(member, vault), 'task', `${sharedTask}.toml`), 'utf8')
    expect.soft(task, `${member}'s copy has every field`).toMatch(/name = "Shared task, renamed by ana"[\s\S]*status = "open"[\s\S]*urgent = true/u)
  }
  expect.soft(problems).toEqual([])
})

test('phase 4: GitLab down while people work, then back; an app killed during a push', async () => {
  test.setTimeout(60 * 60_000)
  const vault = vaultNames().includes('team') ? 'team' : itemAt(vaultNames(), 0)
  const { spawnSync } = await import('node:child_process')
  spawnSync('docker', ['stop', 'poutine-gitlab-multiuser'], { encoding: 'utf8', timeout: 180_000 })
  try {
    const opened = await open('ben', copyPath('ben', vault))
    try {
      writeFileSync(join(copyPath('ben', vault), 'note', `note_offline${stamp()}.md`), noteFile(`note_offline${stamp()}`, 'Written while GitLab was down', 'offline'))
      const line = await syncNow(opened)
      if (!/error|reach|Could not/iu.test(line)) finding('phase 4', vault, `a round with GitLab down did not say so: ${line}`)
    } finally {
      await opened.app.close()
    }
  } finally {
    spawnSync('docker', ['start', 'poutine-gitlab-multiuser'], { encoding: 'utf8', timeout: 180_000 })
  }
  await expect.poll(async () => (await fetch(`${credentials().baseUrl}/api/v4/version`).then((r) => r.status, () => 0)), { timeout: 15 * 60_000, intervals: [10_000] }).toBe(401)
  // Killed during a push: the next launch's round finishes it.
  const killed = await open('cai', copyPath('cai', vault))
  writeFileSync(join(copyPath('cai', vault), 'note', `note_killed${stamp()}.md`), noteFile(`note_killed${stamp()}`, 'Pushed by a killed app', 'killed'))
  const section = await remoteSection(killed.app.page)
  await section.getByRole('button', { name: 'Sync now' }).click()
  await new Promise((resolveWait) => setTimeout(resolveWait, 1_500))
  process.kill(-killed.app.pid, 'SIGKILL')
  await killed.app.close()
  const { problems } = await settleAndCheck('phase 4')
  expect.soft(problems).toEqual([])
})

test('phase 5: access — non-members, a read-only member, a force push backwards, a bad token, an erase on protected main', async () => {
  test.setTimeout(60 * 60_000)
  const { spawnSync } = await import('node:child_process')
  const rails = (ruby: string) => spawnSync('docker', ['exec', '-i', 'poutine-gitlab-multiuser', 'gitlab-rails', 'runner', '-'], { input: ruby, encoding: 'utf8', timeout: 600_000 })
  // 1. Cai, not a member of ana-ben, tries to connect it from a vault of their own.
  if (vaultNames().includes('ana-ben')) {
    const cai = await open('cai', copyPath('cai', '_stranger'))
    try {
      const line = await connectRemote(cai, 'ana-ben')
      if (!/refused|didn.t confirm|Could not|error/iu.test(line)) finding('phase 5', 'ana-ben', `Cai, not a member, connected: ${line}`)
    } finally {
      await cai.app.close()
    }
  }
  // 2. Ben made Reporter on team: read-only, nothing pushed.
  if (vaultNames().includes('team')) {
    rails(`p = Project.find_by_full_path('poutine-test/team'); m = p.project_members.find_by(user: User.find_by_username('ben')); m.update!(access_level: Gitlab::Access::REPORTER)`)
    try {
      const before = await gitlabApi<{ commit: { id: string } }>('ana', `/projects/${itemAt(credentials().projects, 'team').id}/repository/branches/main`)
      await visit('ben', 'team', 'phase 5 reporter', (root) => writeFileSync(join(root, 'note', `note_reporter${stamp()}.md`), noteFile(`note_reporter${stamp()}`, 'Ben as Reporter', 'should stay local')))
      const after = await gitlabApi<{ commit: { id: string } }>('ana', `/projects/${itemAt(credentials().projects, 'team').id}/repository/branches/main`)
      if (after.commit.id !== before.commit.id) finding('phase 5', 'team', 'a Reporter\'s round changed the remote main')
    } finally {
      rails(`p = Project.find_by_full_path('poutine-test/team'); m = p.project_members.find_by(user: User.find_by_username('ben')); m.update!(access_level: Gitlab::Access::DEVELOPER)`)
    }
  }
  // 3. A bad token: a readable error, nothing pushed.
  const vault = itemAt(vaultNames(), 0)
  const bad = await open('ben', copyPath('ben', '_badtoken'))
  try {
    const section = await remoteSection(bad.app.page)
    await section.getByLabel('Remote repository URL').fill(remoteUrl(vault))
    await section.getByLabel('Remote username').fill('ben')
    await section.getByLabel('Remote access token').fill('glpat-not-a-token')
    await section.getByRole('button', { name: /^(Re)?[Cc]onnect$/u }).click()
    await expect.poll(() => statusLine(bad.app.page), { timeout: 120_000 }).toMatch(/Could not|refused|didn.t confirm|rejected/u)
  } finally {
    await bad.app.close()
  }
  // 4. An erase on protected main is refused and changes nothing.
  if (vaultNames().includes('team')) {
    const ana = await open('ana', copyPath('ana', 'team'))
    try {
      const section = await remoteSection(ana.app.page)
      await testControl(ana.socket, 'native-dialog.answer-message-box', { button: 'Erase' })
      await section.getByLabel('Note to erase from remote history').fill('note/note_teamseed.md')
      await section.getByRole('button', { name: 'Erase a note from remote history' }).click()
      await expect.poll(() => statusLine(ana.app.page), { timeout: 120_000 }).toMatch(/protected|Could not erase/u)
    } finally {
      await ana.app.close()
    }
  }
  // 5. Nothing leaked anywhere after all this.
  const { problems } = await settleAndCheck('phase 5')
  expect.soft(problems).toEqual([])
})
