import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentRunHoldFileText, agentRunHoldRelativePath } from './agentRunHold'
import { appendAgentRunLog, createAgentRunServices } from './agentRunServices'
import { poutineElectronLogger } from './logger'
import { commitAgentRunPaths, gitBlobId, type GitRunner } from './agentRunGit'
import { withRepoWriteLock } from './repoWriteLock'
import { gitRun } from '../tests/gitText'
import { agentRunCommitMessage } from '../src/domain/agentRunCommit'
import { agentRunLogRelativePath, type AgentRunLogEntry } from '../src/domain/agentRunLog'
import type { AgentRunRevertResult } from '../src/platform/agentPlatformTypes'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const folders: string[] = []

/** Main's agent-run services over `runGit`, with every other effect inline (no queue; no lock unless given). */
function servicesWith(runGit: GitRunner, lock: typeof withRepoWriteLock = async (_root, fn) => fn({ reclaimedDeadOwner: false })) {
  return createAgentRunServices({
    runGit,
    withRepoWriteLock: lock,
    ensureGitRepo: async () => undefined,
    flushPending: async () => undefined,
    queueVaultOperation: async (_root, fn) => fn({ wrote: () => undefined }),
    identity: () => ({ name: 'Poutine', email: 'poutine@local' }),
    assertSenderVaultRoot: async (_event, vault) => String(vault),
    broadcastRunLogged: () => undefined,
    notifyFailure: () => undefined,
  })
}

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('a quit that cannot finish a run hands it to the next launch (SANDBOX-QUIT)', () => {
  it('keeps the unfinished runs in the hold with their reason, and the next launch logs each once as aborted', async () => {
    const root = temp.make('poutine-agent-quit-')
    folders.push(root)
    mkdirSync(join(root, '.git'))
    const noGit = async () => ({ code: 1, stdout: '', stderr: '' })
    const quitting = servicesWith(noGit)
    const run = { vaultRoot: root, trigger: 'chat' as const, agentName: 'Helper', prompt: 'p' }
    quitting.recorder.begin({ ...run, runId: 'agentrun_held' })
    quitting.recorder.begin({ ...run, runId: 'agentrun_idle' })
    expect(await quitting.recorder.claim('agentrun_held', ['task/task_a.toml'])).toEqual({ ok: true })
    quitting.recorder.aborted('agentrun_held', 'app quit')
    quitting.recorder.aborted('agentrun_idle', 'app quit')
    await quitting.handOffRunsOnQuit()
    const hold = JSON.parse(readFileSync(join(root, agentRunHoldRelativePath), 'utf8')) as { runs: Array<{ runId: string; expiresAt: string; abortReason?: string }> }
    expect(hold.runs.map(({ runId, abortReason }) => ({ runId, abortReason }))).toEqual([
      { runId: 'agentrun_held', abortReason: 'app quit' },
      { runId: 'agentrun_idle', abortReason: 'app quit' },
    ])
    // The run that claimed files keeps sync held; the one that claimed nothing never holds it.
    expect(Date.parse(at(hold.runs, 0).expiresAt)).toBeGreaterThan(Date.now())
    expect(Date.parse(at(hold.runs, 1).expiresAt)).toBeLessThanOrEqual(Date.now())

    const nextLaunch = servicesWith(noGit)
    expect(await nextLaunch.recoverAbandonedRuns(root)).toEqual(['agentrun_held', 'agentrun_idle'])
    expect(await nextLaunch.recoverAbandonedRuns(root)).toEqual([])
    const logged = await nextLaunch.readRunLog(root)
    expect(logged.map(({ runId, status, error }) => ({ runId, status, error }))).toEqual(expect.arrayContaining([
      { runId: 'agentrun_held', status: 'aborted', error: 'app quit' },
      { runId: 'agentrun_idle', status: 'aborted', error: 'app quit' },
    ]))
    expect(logged).toHaveLength(2)
    expect(existsSync(join(root, agentRunHoldRelativePath))).toBe(false)
  })

  async function quitWithTwoRuns(lock?: typeof withRepoWriteLock) {
    const root = temp.make('poutine-agent-quit-lock-')
    folders.push(root)
    mkdirSync(join(root, '.git'))
    const quitting = servicesWith(async () => ({ code: 1, stdout: '', stderr: '' }), lock)
    const run = { vaultRoot: root, trigger: 'chat' as const, agentName: 'Helper', prompt: 'p' }
    quitting.recorder.begin({ ...run, runId: 'agentrun_held' })
    quitting.recorder.begin({ ...run, runId: 'agentrun_idle' })
    expect(await quitting.recorder.claim('agentrun_held', ['task/task_a.toml'])).toEqual({ ok: true })
    quitting.recorder.aborted('agentrun_held', 'app quit')
    quitting.recorder.aborted('agentrun_idle', 'app quit')
    const heldRunIds = () => (JSON.parse(readFileSync(join(root, agentRunHoldRelativePath), 'utf8')) as { runs: Array<{ runId: string }> }).runs.map(({ runId }) => runId)
    return { root, quitting, heldRunIds }
  }

  it('writes the hold under the vault\'s repo write lock: while another writer holds it, nothing is written', async () => {
    const { root, quitting, heldRunIds } = await quitWithTwoRuns(withRepoWriteLock)
    expect(heldRunIds()).toEqual(['agentrun_held'])
    let release: () => void = () => {}
    let holding: () => void = () => {}
    const held = new Promise<void>((resolve) => { holding = resolve })
    const otherWriter = withRepoWriteLock(root, () => new Promise<void>((resolve) => { release = resolve; holding() }))
    await held
    const handoff = withSettledFlag(quitting.handOffRunsOnQuit())
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(handoff.settled).toBe(false)
    expect(heldRunIds()).toEqual(['agentrun_held'])
    release()
    await otherWriter
    await handoff.promise
    expect(heldRunIds()).toEqual(['agentrun_held', 'agentrun_idle'])
  })

  it('a run the quit\'s deadline cut off that finishes after the handoff keeps the other unfinished runs in the hold', async () => {
    const { quitting, heldRunIds } = await quitWithTwoRuns()
    await quitting.handOffRunsOnQuit()
    expect(heldRunIds()).toEqual(['agentrun_held', 'agentrun_idle'])
    await quitting.recorder.finish('agentrun_held')
    expect(heldRunIds()).toEqual(['agentrun_idle'])
  })
})

function withSettledFlag(promise: Promise<void>) {
  const state = { settled: false, promise: promise.finally(() => { state.settled = true }) }
  return state
}

describe('agent run log append (SEC-1)', () => {
  it('does not follow a .poutine symlink when an abandoned run is logged', async () => {
    const root = temp.make('poutine-agent-log-')
    const outside = temp.make('poutine-agent-log-outside-')
    folders.push(root, outside)
    const secret = join(outside, 'secret.txt')
    writeFileSync(secret, 'secret')
    mkdirSync(join(root, '.git'))
    writeFileSync(join(root, agentRunHoldRelativePath), agentRunHoldFileText([{
      runId: 'agentrun_dead',
      expiresAt: '2099-01-01T00:00:00.000Z',
      startedAt: '2026-01-01T00:00:00.000Z',
    }]))
    symlinkSync(outside, join(root, '.poutine'))
    const services = servicesWith(async () => ({ code: 1, stdout: '', stderr: '' }))

    await expect(services.recoverAbandonedRuns(root)).rejects.toThrow(/symbolic link/u)

    expect(readFileSync(secret, 'utf8')).toBe('secret')
    expect(existsSync(join(outside, 'agent-runs.jsonl'))).toBe(false)
  })

  it('reads past a torn last line and reports it, and the next append starts a fresh line (SD6)', async () => {
    const root = temp.make('poutine-agent-log-torn-')
    folders.push(root)
    const entry = (runId: string): AgentRunLogEntry => ({
      runId, agentName: 'Helper', trigger: 'chat', prompt: '', startedAt: '2026-10-01T00:00:00.000Z', finishedAt: '2026-10-01T00:00:01.000Z',
      durationMs: 1000, status: 'ok', models: [], toolCalls: [], files: [],
    })
    await appendAgentRunLog(root, entry('run_whole'))
    writeFileSync(join(root, agentRunLogRelativePath), `${readFileSync(join(root, agentRunLogRelativePath), 'utf8')}{"runId":"run_torn","sta`)
    const warn = vi.spyOn(poutineElectronLogger, 'warn').mockImplementation(() => undefined)
    try {
      const services = servicesWith(async () => ({ code: 0, stdout: '', stderr: '' }))
      expect((await services.readRunLog(root)).map((logged) => logged.runId)).toEqual(['run_whole'])
      expect(warn).toHaveBeenCalledWith('agent_run_log.line_skipped', { path: agentRunLogRelativePath, lineNumber: 2 })
      await appendAgentRunLog(root, entry('run_after'))
      expect((await services.readRunLog(root)).map((logged) => logged.runId)).toEqual(['run_after', 'run_whole'])
    } finally {
      warn.mockRestore()
    }
  })
})

describe('revert through main reads this device\'s whole run log (FR85)', () => {
  const runGit: GitRunner = gitRun
  const git = async (root: string, ...args: string[]) => (await runGit(root, args)).stdout.trim()
  const identity = { name: 'Poutine', email: 'poutine@local' }

  /** A git vault with one committed agent run (`run_logged` wrote run.md), and a run-log entry maker. */
  async function vaultWithCommittedRun() {
    const root = temp.make('poutine-agent-revert-')
    folders.push(root)
    await git(root, 'init', '-q')
    writeFileSync(join(root, 'keep.md'), 'kept\n')
    await git(root, 'add', '-A')
    await git(root, '-c', 'user.name=User', '-c', 'user.email=user@local', 'commit', '-q', '-m', 'seed')
    const base = await git(root, 'rev-parse', 'HEAD')
    writeFileSync(join(root, 'run.md'), 'written by the agent\n')
    const claims = [{ path: 'run.md', base }]
    const run = await commitAgentRunPaths({ runGit, root, claims, message: agentRunCommitMessage({ agentName: 'Helper', runId: 'run_logged', trigger: 'chat' }, claims), identity })
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    const revision = run.revision
    const logged = (runId: string, commit?: { revision: string; shortRevision: string }, text: Partial<AgentRunLogEntry> = {}): AgentRunLogEntry => ({
      runId, agentName: 'Helper', trigger: 'chat', prompt: '', startedAt: '2026-10-01T00:00:00.000Z', finishedAt: '2026-10-01T00:00:01.000Z',
      durationMs: 1000, status: 'ok', models: [], toolCalls: [], files: commit ? run.files : [], ...(commit ? { commit } : {}), ...text,
    })
    const revertIpc = () => {
      const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
      const services = servicesWith(runGit)
      services.registerIpc({ handle: (channel, listener) => { handlers.set(channel, listener as never) } })
      const revert = (target: string, options?: { dryRun?: boolean }) => handlers.get('agent:revert-run')!({}, root, target, options) as Promise<AgentRunRevertResult>
      return { services, revert }
    }
    return { root, run, revision, logged, revertIpc }
  }

  it('stores a run redacted in an owner-only file and still reverts it from that entry (PV7)', async () => {
    const { root, revision, logged, revertIpc } = await vaultWithCommittedRun()
    const apiKey = `sk-ant-${'a1B2'.repeat(6)}`
    const bearer = 'Bearer abc.def-ghi'
    await appendAgentRunLog(root, logged('run_logged', { revision, shortRevision: revision.slice(0, 7) }, {
      prompt: `Summarise run.md with key ${apiKey}`,
      result: `Done; used ${bearer}`,
      error: `401 for ${apiKey}`,
      commitError: `push refused ${apiKey}`,
      toolCalls: [{ name: 'http', input: `Authorization: ${bearer}` }],
    }))

    const stored = readFileSync(join(root, agentRunLogRelativePath), 'utf8')
    expect(stored).not.toContain(apiKey)
    expect(stored).not.toContain('abc.def-ghi')
    if (process.platform !== 'win32') expect(statSync(join(root, agentRunLogRelativePath)).mode & 0o777).toBe(0o600)
    const { services, revert } = revertIpc()
    const [entry] = await services.readRunLog(root)
    expect(entry).toMatchObject({
      runId: 'run_logged',
      commit: { revision },
      files: [{ path: 'run.md' }],
      prompt: 'Summarise run.md with key [secret]',
      result: 'Done; used Bearer [secret]',
      error: '401 for [secret]',
      commitError: 'push refused [secret]',
      toolCalls: [{ name: 'http', input: 'Authorization: Bearer [secret]' }],
    })
    expect(await revert(revision)).toMatchObject({ ok: true, files: ['run.md'] })
    expect(existsSync(join(root, 'run.md'))).toBe(false)
  })

  it('reverts a run logged 150 runs ago and refuses an unlogged look-alike, leaving the tree as it was', async () => {
    const { root, run, logged, revertIpc } = await vaultWithCommittedRun()
    if (!run.revision) throw new Error('run commit failed')
    mkdirSync(join(root, '.poutine'))
    const lines = [logged('run_logged', { revision: run.revision, shortRevision: run.revision.slice(0, 7) }), ...Array.from({ length: 150 }, (_, index) => logged(`run_later_${index}`))]
    writeFileSync(join(root, agentRunLogRelativePath), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
    writeFileSync(join(root, 'keep.md'), 'spoofed\n')
    await git(root, 'add', '-A')
    await git(root, '-c', 'user.name=Else', '-c', 'user.email=else@example.com', 'commit', '-q', '-m', 'agent: Helper · run run_spoof · chat', '-m', 'Poutine-Agent-Base: none keep.md')
    const spoof = await git(root, 'rev-parse', 'HEAD')

    const { revert } = revertIpc()

    expect(await revert(spoof, { dryRun: true })).toMatchObject({ ok: false, code: 'not-recorded' })
    expect(await revert(spoof)).toMatchObject({ ok: false, code: 'not-recorded' })
    expect(await git(root, 'rev-parse', 'HEAD')).toBe(spoof)
    expect(readFileSync(join(root, 'keep.md'), 'utf8')).toBe('spoofed\n')

    expect(await revert(run.revision, { dryRun: true })).toMatchObject({ ok: true, files: ['run.md'], changes: [{ path: 'run.md', status: 'A' }] })
    expect(existsSync(join(root, 'run.md'))).toBe(true)
    expect(await revert(run.revision)).toMatchObject({ ok: true, files: ['run.md'] })
    expect(existsSync(join(root, 'run.md'))).toBe(false)
    expect(readFileSync(join(root, 'keep.md'), 'utf8')).toBe('spoofed\n')
  })
})

describe('the agent\'s written blob comes from its own write job (FR87)', () => {
  /** A git vault with a task and an attachment asset, and main's services over it. */
  async function vaultWithRun(prefix: string, files: Record<string, string>) {
    const root = temp.make(prefix)
    folders.push(root)
    const git = async (...args: string[]) => (await gitRun(root, args)).stdout.trim()
    await git('init', '-q')
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    await git('add', '-A')
    await git('-c', 'user.name=User', '-c', 'user.email=user@local', 'commit', '-q', '-m', 'seed')
    const services = servicesWith(gitRun)
    const runWindow = 7
    /** One write-queue job: it writes the file, then main's queue reports the change inside the job, with its run tag. */
    const queueJob = (path: string, text: string, origin: number, agentRunId?: string) => {
      writeFileSync(join(root, path), text)
      services.queueChanged(root, path, 'change', origin, agentRunId)
    }
    services.recorder.begin({ runId: 'agentrun_0001', vaultRoot: root, trigger: 'chat', agentName: 'Poutine Agent', prompt: 'Tidy', origin: runWindow })
    const finish = async () => {
      services.recorder.exited('agentrun_0001', { code: 0 })
      const entry = await services.recorder.finish('agentrun_0001')
      return entry?.commit?.revision ?? ''
    }
    return { root, git, services, runWindow, queueJob, finish }
  }

  it('a user edit in the run\'s window, before or after the agent\'s own write, in a file or a claimed asset folder, is never taken for the agent\'s', async () => {
    const { root, git, services, runWindow, queueJob, finish } = await vaultWithRun('poutine-agent-wrote-', {
      'task/task_a.toml': 'name = "Before"\n',
      'assets/attachments/attachment_b/chart.png': 'png before',
    })
    const claimed = ['task/task_a.toml', 'assets/attachments/attachment_b']
    expect(await services.recorder.claim('agentrun_0001', claimed)).toEqual({ ok: true })
    // The user types into the run's own window after the claim, before the agent's write lands.
    queueJob('task/task_a.toml', 'name = "Before"\nnotes = "typed first"\n', runWindow)
    queueJob('task/task_a.toml', 'name = "After"\n', runWindow, 'agentrun_0001')
    queueJob('assets/attachments/attachment_b/chart.png', 'png by the agent', runWindow, 'agentrun_0001')
    // Another window's edit, and the user's edits after the agent's, are never the agent's either.
    queueJob('task/task_a.toml', 'name = "After"\nnotes = "typed in another window"\n', 8)
    queueJob('task/task_a.toml', 'name = "After"\nnotes = "typed by the user"\n', runWindow)
    queueJob('assets/attachments/attachment_b/chart.png', 'png edited by the user', runWindow)
    const revision = await finish()
    const body = await git('log', '-1', '--format=%b', revision)
    expect(body).toContain(`Poutine-Agent-Wrote: ${gitBlobId('name = "After"\n')} task/task_a.toml`)
    expect(body).toContain(`Poutine-Agent-Wrote: ${gitBlobId('png by the agent')} assets/attachments/attachment_b/chart.png`)
    // The run commit took the user's text; a revert would drop it, so it refuses both files.
    expect(await services.revertRun(root, revision)).toMatchObject({ ok: false, code: 'conflict', conflicts: ['assets/attachments/attachment_b/chart.png', 'task/task_a.toml'] })
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toContain('typed by the user')
    expect(readFileSync(join(root, 'assets/attachments/attachment_b/chart.png'), 'utf8')).toBe('png edited by the user')
  })

  it('records the blob git gives the file under the vault\'s own eol settings, so a CRLF write does not refuse the revert', async () => {
    const { root, git, services, runWindow, queueJob, finish } = await vaultWithRun('poutine-agent-eol-', { 'note/note_a.md': 'before\n' })
    // The vault's own git config converts CRLF to LF on add, so the run commit holds LF text.
    await git('config', 'core.autocrlf', 'true')
    // An untracked .gitattributes is never read by main's git (GIT_ATTR_SOURCE, SEC-6).
    writeFileSync(join(root, '.gitattributes'), '*.md -text\n')
    expect(await services.recorder.claim('agentrun_0001', ['note/note_a.md'])).toEqual({ ok: true })
    queueJob('note/note_a.md', 'written by the agent\r\nsecond line\r\n', runWindow, 'agentrun_0001')
    const revision = await finish()
    expect(await git('log', '-1', '--format=%b', revision)).toContain(`Poutine-Agent-Wrote: ${gitBlobId('written by the agent\nsecond line\n')} note/note_a.md`)
    expect(await services.revertRun(root, revision)).toMatchObject({ ok: true })
    // Checked out under the same autocrlf setting.
    expect(readFileSync(join(root, 'note/note_a.md'), 'utf8')).toBe('before\r\n')
  })
})
