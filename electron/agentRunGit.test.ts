import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { parseAgentRunCommitSubject, parseAgentRunRevertSubject } from '../src/domain/agentRunCommit'
import { revertAgentRunCommit } from './agentRunGit'
import { hardenedGitEnv } from './gitCommand'
import { binaryBefore, claimsAt, git, identity, recordedFor, runGit, setupAgentRunRepo } from '../src/test/agentRunGitFixture'
import { gitBin } from '../scripts/lib/gitBin.mjs'

const { agentRun, commitAll, runCommit, simulateRun, write } = setupAgentRunRepo()

let root = ''
beforeEach(() => {
  root = agentRun.root
})

describe('agent run commits (A2)', () => {
  it('commits exactly the run\'s paths as ONE commit named with agent, run id and trigger', async () => {
    write('note/note_keep.md', 'a user edit during the run\n')
    const headBefore = git(root, 'rev-parse', 'HEAD')
    const result = await simulateRun()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(git(root, 'rev-list', '--count', `${headBefore}..HEAD`)).toBe('1')
    expect(result.revision).toBe(git(root, 'rev-parse', 'HEAD'))
    const subject = git(root, 'log', '-1', '--format=%s')
    expect(parseAgentRunCommitSubject(subject)).toEqual({ agentName: 'Poutine Agent', runId: 'run_3f9a2c', trigger: 'schedule' })
    expect(git(root, 'log', '-1', '--format=%b')).toContain('Poutine-Agent-Schedule: routine_daily')
    expect(git(root, 'log', '-1', '--format=%an <%ae>')).toBe('Poutine Test Mac <mac@poutine.local>')
    expect(result.files).toEqual([
      { status: 'M', path: 'assets/attachments/attachment_b/chart.png' },
      { status: 'A', path: 'note/note_c.md' },
      { status: 'D', path: 'note/note_d.md' },
      { status: 'M', path: 'task/task_a.toml' },
    ])
    // The unrelated user edit is not folded into the run's commit.
    expect(git(root, 'status', '--porcelain')).toBe('M note/note_keep.md')
  })

  it('makes no commit when the run changed nothing', async () => {
    const headBefore = git(root, 'rev-parse', 'HEAD')
    const result = await runCommit(claimsAt(headBefore, ['task/task_a.toml', 'note/never.md']))
    expect(result).toEqual({ ok: true, revision: null, files: [] })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(headBefore)
  })

  it('commits in the temp repo when the parent exports a git author, index and directory', () => {
    const leakedIndex = join(root, 'leaked-index')
    writeFileSync(leakedIndex, 'not an index')
    const env = hardenedGitEnv({
      ...process.env,
      GIT_AUTHOR_NAME: 'Leaked',
      GIT_AUTHOR_EMAIL: 'leak@evil',
      GIT_COMMITTER_NAME: 'Leaked',
      GIT_COMMITTER_EMAIL: 'leak@evil',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
      GIT_INDEX_FILE: leakedIndex,
      GIT_DIR: join(root, 'not-a-git-dir'),
      GIT_WORK_TREE: join(root, 'not-a-work-tree'),
    })
    const run = (args: string[]) => spawnSync(gitBin, args, { cwd: root, env, encoding: 'utf8' })
    write('note/note_isolated.md', 'isolated\n')
    expect(run(['add', 'note/note_isolated.md']).status).toBe(0)
    expect(run(['-c', 'user.name=Isolated', '-c', 'user.email=isolated@poutine.local', 'commit', '-q', '-m', 'isolated']).status).toBe(0)
    expect(run(['log', '-1', '--format=%an <%ae>']).stdout.trim()).toBe('Isolated <isolated@poutine.local>')
    expect(run(['ls-tree', '-r', '--name-only', 'HEAD']).stdout).toContain('note/note_isolated.md')
    expect(run(['ls-tree', '-r', '--name-only', 'HEAD']).stdout).not.toContain('leaked-index')
  })
})

describe('revert an agent run (A2)', () => {
  it('restores every file the run touched byte-identically and removes files it created, as one commit', async () => {
    const run = await simulateRun()
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    const result = await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run) })
    expect(result).toMatchObject({ ok: true, runId: 'run_3f9a2c' })
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toBe('name = "Before"\r\n')
    expect(Uint8Array.from(readFileSync(join(root, 'assets/attachments/attachment_b/chart.png')))).toEqual(binaryBefore)
    expect(existsSync(join(root, 'note/note_c.md'))).toBe(false)
    expect(readFileSync(join(root, 'note/note_d.md'), 'utf8')).toBe('# To be deleted\n')
    expect(git(root, 'status', '--porcelain')).toBe('')
    expect(parseAgentRunRevertSubject(git(root, 'log', '-1', '--format=%s'))).toEqual({ runId: 'run_3f9a2c' })
    // The vault tree equals the tree before the run.
    expect(git(root, 'rev-parse', 'HEAD^{tree}')).toBe(git(root, 'rev-parse', `${run.revision}^^{tree}`))
  })

  it('says a run that was already reverted is already reverted, not a conflict (FR88)', async () => {
    const run = await simulateRun()
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    const recordedRuns = recordedFor(run)
    expect(await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns })).toMatchObject({ ok: true })
    const headBefore = git(root, 'rev-parse', 'HEAD')
    const again = await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns })
    expect(again).toMatchObject({ ok: false, code: 'already-reverted', reason: expect.stringMatching(/^Already reverted/u) })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(headBefore)
  })

  it('raises a conflict instead of clobbering when a later edit touched a file the run changed', async () => {
    const run = await simulateRun()
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    write('task/task_a.toml', 'name = "After, then edited by the user"\n')
    commitAll('save: macos later edit')
    write('note/note_c.md', 'uncommitted user edit\n')
    const headBefore = git(root, 'rev-parse', 'HEAD')
    const result = await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run) })
    expect(result).toMatchObject({ ok: false, code: 'conflict', conflicts: ['note/note_c.md', 'task/task_a.toml'] })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(headBefore)
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toBe('name = "After, then edited by the user"\n')
    expect(readFileSync(join(root, 'note/note_c.md'), 'utf8')).toBe('uncommitted user edit\n')
    expect(existsSync(join(root, 'note/note_d.md'))).toBe(false)
  })

  it('refuses to revert a file the user edited while the run held it, keeping the typing (FR87)', async () => {
    const base = git(root, 'rev-parse', 'HEAD')
    write('task/task_a.toml', 'name = "After"\n')
    const agentBlob = git(root, 'hash-object', 'task/task_a.toml')
    // The user types into the held file before the run commits: the run commit takes their text.
    write('task/task_a.toml', 'name = "After"\nnotes = "typed by the user during the run"\n')
    const run = await runCommit([{ path: 'task/task_a.toml', base }], new Map([['task/task_a.toml', agentBlob]]))
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    expect(git(root, 'log', '-1', '--format=%b')).toContain(`Poutine-Agent-Wrote: ${agentBlob} task/task_a.toml`)
    const result = await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run) })
    expect(result).toMatchObject({ ok: false, code: 'conflict', conflicts: ['task/task_a.toml'] })
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toContain('typed by the user during the run')
  })

  it('still reverts when later edits touched only other files', async () => {
    const run = await simulateRun()
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    write('note/note_keep.md', 'later unrelated edit\n')
    commitAll('save: macos unrelated')
    const result = await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run) })
    expect(result.ok).toBe(true)
    expect(readFileSync(join(root, 'note/note_keep.md'), 'utf8')).toBe('later unrelated edit\n')
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toBe('name = "Before"\r\n')
  })

  it('refuses commits that are not agent runs', async () => {
    const result = await revertAgentRunCommit({ runGit, root, revision: git(root, 'rev-parse', 'HEAD'), identity, recordedRuns: [] })
    expect(result).toMatchObject({ ok: false, code: 'not-agent-run' })
    expect(await revertAgentRunCommit({ runGit, root, revision: 'not a revision', identity, recordedRuns: [] })).toMatchObject({ ok: false, code: 'not-agent-run' })
  })
})

