/**
 * Chaos cases for sandboxed-agent runs (A2: one commit per run, the sync hold):
 * a kill -9 of the process running the run at every kind of step boundary, and a
 * Mac that sleeps in the middle of a run. After a kill and a relaunch the run is
 * either committed once or cleanly abandoned (its files kept and committed as
 * ordinary edits, logged once), and its sync hold never outlives the process.
 */
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseAgentRunCommitSubject } from '../src/domain/agentRunCommit'
import { agentRunLogRelativePath, parseAgentRunLog } from '../src/domain/agentRunLog'
import { chaosTestTimeout, forEachChaosSeed } from '../src/test/chaosTesting'
import type { GitRunner } from './agentRunGit'
import { agentRunHoldActive, agentRunHoldRelativePath } from './agentRunHold'
import { abandonedAgentRunError, createAgentRunServices } from './agentRunServices'
import { gitRun, gitText } from '../tests/gitText'
import { repoWriteLockDir, withRecoveredRepoWriteLock, withRepoWriteLock } from './repoWriteLock'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const repoRoot = resolve(__dirname, '..')
// Start jiti through node itself (process.execPath), not a package bin shebang shim. On the
// Children of shebang launches once sat launch-suspended for several seconds (a
// one-off macOS stall); an execPath launch avoids it.
const jiti = join(repoRoot, 'node_modules/jiti/lib/jiti-cli.mjs')
const roots: string[] = []

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true })
})

const git = (root: string, ...args: string[]) => gitText(root, ['-c', 'user.name=Seed', '-c', 'user.email=seed@poutine.local', ...args])

let vaultTemplate = ''

beforeAll(() => {
  vaultTemplate = temp.make('poutine-chaos-template-')
  mkdirSync(join(vaultTemplate, 'note'), { recursive: true })
  git(vaultTemplate, 'init', '-q', '-b', 'main')
  writeFileSync(join(vaultTemplate, '.gitignore'), '.poutine/\n')
  writeFileSync(join(vaultTemplate, 'note', 'note_existing.md'), 'before the run\n')
  git(vaultTemplate, 'add', '-A')
  git(vaultTemplate, 'commit', '-q', '-m', 'seed')
})

afterAll(() => {
  if (vaultTemplate) rmSync(vaultTemplate, { recursive: true, force: true })
})

function seededVault() {
  const base = temp.make('poutine-chaos-agent-')
  roots.push(base)
  const root = join(base, 'vault')
  cpSync(vaultTemplate, root, { recursive: true, preserveTimestamps: true })
  return { base, root }
}

const runGit: GitRunner = gitRun

/** The run services as main wires them (real git, the real cross-process repo write lock). */
function services(clock: { now?: () => number; monotonicNow?: () => number } = {}) {
  let queue: Promise<unknown> = Promise.resolve()
  return createAgentRunServices({
    runGit,
    withRepoWriteLock,
    ensureGitRepo: async () => undefined,
    flushPending: async () => undefined,
    // The vault write queue, as main wires it (one job at a time).
    queueVaultOperation: (_root, fn) => {
      const run = queue.catch(() => undefined).then(() => fn({ wrote: () => undefined }))
      queue = run.catch(() => undefined)
      return run
    },
    identity: () => ({ name: 'Poutine Mac', email: 'mac@poutine.local' }),
    assertSenderVaultRoot: async (_event, root) => String(root),
    broadcastRunLogged: () => undefined,
    notifyFailure: () => undefined,
    ...clock,
  })
}

/** What main's vault:watch does after the recovery: commit everything dirty (commitWorkspaceSnapshot). */
async function snapshotCommit(root: string) {
  await withRecoveredRepoWriteLock(root, async () => {
    if (!git(root, 'status', '--porcelain')) return
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'save: macos snapshot')
  })
}

/** What the LAN helper does at the start of a sync (LibGit2VaultRepository.commitLocalChanges). */
function helperSync(root: string, now: Date): 'deferred' | 'committed' | 'clean' {
  const holdPath = join(root, agentRunHoldRelativePath)
  if (existsSync(holdPath) && agentRunHoldActive(readFileSync(holdPath, 'utf8'), now)) return 'deferred'
  if (!git(root, 'status', '--porcelain')) return 'clean'
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'save: macos helper sync')
  return 'committed'
}

function runCommits(root: string, runId: string) {
  return git(root, 'log', '--format=%H %s').split('\n').filter((line) => parseAgentRunCommitSubject(line.slice(41))?.runId === runId).map((line) => line.slice(0, 40))
}

function runLogEntries(root: string, runId: string) {
  const path = join(root, agentRunLogRelativePath)
  return existsSync(path) ? parseAgentRunLog(readFileSync(path, 'utf8')).filter((entry) => entry.runId === runId) : []
}

function runChild(config: object): Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }> {
  return new Promise((done, fail) => {
    // Node writes a stderr warning when both NO_COLOR and FORCE_COLOR are set. The child
    // must stay silent about the run, so drop NO_COLOR and keep the color behavior.
    const env = { ...process.env }
    delete env.NO_COLOR
    const child = spawn(process.execPath, [jiti, join(__dirname, 'chaos/agentRunChild.ts'), JSON.stringify(config)], { stdio: ['ignore', 'pipe', 'pipe'], env })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail(new Error('agent run child hung')) }, 30_000)
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      done({ code, signal, stderr })
    })
  })
}

describe('kill -9 during an agent run (chaos)', () => {
  it('the run is committed once or cleanly abandoned, logged once, and its sync hold goes with the process', async () => {
    await forEachChaosSeed('agentRun.kill9', { seeds: [3, 7, 9, 14, 22, 31] }, async (random) => {
      const { base, root } = seededVault()
      const runId = `agentrun_chaos${random.seed}`
      const files = [
        { path: 'note/note_existing.md', text: `rewritten by the run (${random.seed})\n` },
        ...Array.from({ length: random.int(1, 3) }, (_, index) => ({ path: `note/note_agent${index}.md`, text: `agent note ${index} (${random.seed})\n` })),
      ]
      const killAt = random.int(1, 40)
      const killInsideGit = random.chance(0.3)
      const exit = await runChild({ root, runId, files, killAt, killInsideGit })
      expect(exit.stderr, `seed ${random.seed}`).toBe('')
      const trace = existsSync(join(base, 'checkpoints.log')) ? readFileSync(join(base, 'checkpoints.log'), 'utf8') : ''
      const context = `seed ${random.seed} killAt ${killAt}${killInsideGit ? ' (inside git)' : ''}, exit ${exit.signal ?? exit.code}\n${trace}`
      const written = files.filter((file) => trace.includes(`wrote ${file.path}\n`))
      // A git the kill interrupted may have left its index.lock; by the relaunch it is stale.
      const indexLock = join(root, '.git', 'index.lock')
      if (existsSync(indexLock)) utimesSync(indexLock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
      // Likewise the repo write lock the killed run held: its heartbeat stopped with it (SYNC-3).
      const lockOwner = join(repoWriteLockDir(root), 'owner')
      if (existsSync(lockOwner)) utimesSync(lockOwner, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))

      // Relaunch: main opens the vault (recovery, then the snapshot commit).
      await services().recoverAbandonedRuns(root)
      await snapshotCommit(root)

      // The hold went with the process: the helper syncs at once.
      expect(helperSync(root, new Date()), context).toBe('clean')
      expect(existsSync(join(root, agentRunHoldRelativePath)), context).toBe(false)
      expect(existsSync(repoWriteLockDir(root)), context).toBe(false)
      // Committed at most once, and nothing the run wrote is lost or left uncommitted.
      const commits = runCommits(root, runId)
      expect(commits.length, context).toBeLessThanOrEqual(1)
      for (const file of written) {
        expect(readFileSync(join(root, file.path), 'utf8'), `${file.path}\n${context}`).toBe(file.text)
        expect(git(root, 'show', `HEAD:${file.path}`), `${file.path}\n${context}`).toBe(file.text.trim())
      }
      if (commits.length === 1) {
        const inRunCommit = git(root, 'show', '--name-only', '--format=', at(commits, 0)).split('\n').filter(Boolean)
        for (const file of written) expect(inRunCommit, `${file.path} in the run commit\n${context}`).toContain(file.path)
      }
      // Logged exactly once as soon as it wrote anything; an abandoned run says so.
      const entries = runLogEntries(root, runId)
      expect(entries.length, context).toBeLessThanOrEqual(1)
      if (written.length > 0) expect(entries.length, context).toBe(1)
      if (exit.code === 0) expect(entries[0]?.status, context).toBe('ok')
      else if (entries[0]?.status !== 'ok' && entries[0]) expect(entries[0].error, context).toBeTruthy()
      if (entries[0]?.commit) expect(commits, context).toEqual([entries[0].commit.revision])
      expect(git(root, 'fsck', '--no-dangling'), context).not.toMatch(/error|broken|missing/iu)
      // A second launch changes nothing (recovery is idempotent).
      expect(await services().recoverAbandonedRuns(root)).toEqual([])
      expect(runLogEntries(root, runId).length).toBe(entries.length)
    })
  }, chaosTestTimeout(180_000))

  it('an abandoned run is logged as abandoned and its files become an ordinary commit', async () => {
    const { base, root } = seededVault()
    const files = [{ path: 'note/note_agent0.md', text: 'half-done\n' }, { path: 'note/note_agent1.md', text: 'never written\n' }]
    // Killed right after its first file: checkpoints begun(1) … wrote note_agent0 — then the next claim's flush.
    const traceUntil = async () => {
      for (let killAt = 1; killAt < 40; killAt += 1) {
        rmSync(join(base, 'checkpoints.log'), { force: true })
        git(root, 'reset', '-q', '--hard', 'HEAD')
        git(root, 'clean', '-q', '-fdx', 'note')
        rmSync(join(root, '.poutine'), { recursive: true, force: true })
        rmSync(join(root, agentRunHoldRelativePath), { force: true })
        await runChild({ root, runId: 'agentrun_abandon', files, killAt, killInsideGit: false })
        const trace = readFileSync(join(base, 'checkpoints.log'), 'utf8').trim().split('\n')
        if (trace.at(-1)?.endsWith('wrote note/note_agent0.md')) return
      }
      throw new Error('no kill point right after the first write')
    }
    await traceUntil()
    expect(agentRunHoldActive(readFileSync(join(root, agentRunHoldRelativePath), 'utf8'), new Date()), 'the dead run still holds sync before the relaunch').toBe(true)

    expect(await services().recoverAbandonedRuns(root)).toEqual(['agentrun_abandon'])
    await snapshotCommit(root)
    expect(runCommits(root, 'agentrun_abandon')).toEqual([])
    expect(git(root, 'show', 'HEAD:note/note_agent0.md')).toBe('half-done')
    const [entry] = runLogEntries(root, 'agentrun_abandon')
    expect(entry).toMatchObject({ status: 'error', error: abandonedAgentRunError, agentName: 'Chaos Agent', trigger: 'schedule', routineId: 'routine_chaos' })
  }, chaosTestTimeout(120_000))

  it('keeps a live run of this process in the hold', async () => {
    const { root } = seededVault()
    const svc = services()
    svc.recorder.begin({ runId: 'agentrun_live', vaultRoot: root, trigger: 'chat', agentName: 'Poutine Agent', prompt: 'x' })
    await svc.recorder.claim('agentrun_live', ['note/note_live.md'])
    writeFileSync(join(root, agentRunHoldRelativePath), readFileSync(join(root, agentRunHoldRelativePath), 'utf8').replace('"runs":[', '"runs":[{"runId":"agentrun_dead","expiresAt":"2099-01-01T00:00:00.000Z"},'))
    expect(await svc.recoverAbandonedRuns(root)).toEqual(['agentrun_dead'])
    expect(readFileSync(join(root, agentRunHoldRelativePath), 'utf8')).toContain('agentrun_live')
    expect(readFileSync(join(root, agentRunHoldRelativePath), 'utf8')).not.toContain('agentrun_dead')
    await svc.recorder.finish('agentrun_live')
  })
})

describe('the Mac sleeps in the middle of an agent run (chaos)', () => {
  it('the wake sync does not split the run: it stays ONE commit, and its hold still ends', async () => {
    const { root } = seededVault()
    let wall = Date.parse('2026-09-29T10:00:00.000Z')
    let mono = 1_000
    const monitor = new EventEmitter()
    const svc = services({ now: () => wall, monotonicNow: () => mono })
    svc.wirePowerEvents(monitor)
    const settle = () => new Promise((done) => setTimeout(done, 50))
    const { recorder } = svc
    recorder.begin({ runId: 'agentrun_sleep', vaultRoot: root, trigger: 'schedule', agentName: 'Poutine Agent', prompt: 'x' })
    await recorder.claim('agentrun_sleep', ['note/note_a.md'])
    writeFileSync(join(root, 'note/note_a.md'), 'a\n')
    wall += 5 * 60_000
    mono += 5 * 60_000

    // Lid closed for 40 minutes: the wall clock moves, the hold timer (and the run) do not.
    monitor.emit('suspend')
    await settle()
    wall += 40 * 60_000
    // The helper may sync on wake before main has handled 'resume'.
    expect(helperSync(root, new Date(wall))).toBe('deferred')
    monitor.emit('resume')
    await settle()
    expect(helperSync(root, new Date(wall))).toBe('deferred')

    await recorder.claim('agentrun_sleep', ['note/note_b.md'])
    writeFileSync(join(root, 'note/note_b.md'), 'b\n')
    recorder.exited('agentrun_sleep', { code: 0 })
    await recorder.finish('agentrun_sleep')
    const commits = runCommits(root, 'agentrun_sleep')
    expect(commits).toHaveLength(1)
    expect(git(root, 'show', '--name-only', '--format=', at(commits, 0)).split('\n').filter(Boolean).sort()).toEqual(['note/note_a.md', 'note/note_b.md'])
    expect(git(root, 'log', '--format=%s').split('\n').filter((subject) => subject.includes('helper sync'))).toEqual([])
  })

  it('after the wake the hold has what its timer has left, so a hung run cannot hold sync forever', async () => {
    const { root } = seededVault()
    let wall = Date.parse('2026-09-29T10:00:00.000Z')
    let mono = 0
    const monitor = new EventEmitter()
    const svc = services({ now: () => wall, monotonicNow: () => mono })
    svc.wirePowerEvents(monitor)
    const settle = () => new Promise((done) => setTimeout(done, 50))
    svc.recorder.begin({ runId: 'agentrun_hung', vaultRoot: root, trigger: 'chat', agentName: 'Poutine Agent', prompt: 'x' })
    await svc.recorder.claim('agentrun_hung', ['note/note_a.md'])
    wall += 10 * 60_000
    mono += 10 * 60_000
    monitor.emit('suspend')
    await settle()
    wall += 3 * 60 * 60_000
    monitor.emit('resume')
    await settle()
    const hold = readFileSync(join(root, agentRunHoldRelativePath), 'utf8')
    // 35 min hold − 10 min used = 25 min left from the wake.
    expect(agentRunHoldActive(hold, new Date(wall + 24 * 60_000))).toBe(true)
    expect(agentRunHoldActive(hold, new Date(wall + 26 * 60_000))).toBe(false)
    await svc.recorder.finish('agentrun_hung')
  })
})
