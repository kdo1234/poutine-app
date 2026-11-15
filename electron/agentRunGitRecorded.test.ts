import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { parseAgentRunCommitSubject } from '../src/domain/agentRunCommit'
import { revertAgentRunCommit } from './agentRunGit'
import { claimsAt, git, identity, meta, recordedFor, runGit, setupAgentRunRepo } from '../src/test/agentRunGitFixture'

const { agentRun, commitAll, runCommit, simulateRun, write } = setupAgentRunRepo()

let root = ''
beforeEach(() => {
  root = agentRun.root
})

describe('revert only what this device recorded (FR85, FR86)', () => {
  it('refuses a hand-made commit that looks like an agent run and leaves the tree as it was (batch-3B S4 spoof)', async () => {
    write('note/note_x.md', 'innocent edit\n')
    git(root, 'add', '-A')
    git(root, '-c', 'user.name=Someone Else', '-c', 'user.email=else@example.com', 'commit', '-q', '-m', 'agent: Helper · run run_spoof · chat', '-m', 'Poutine-Agent-Base: none note\nPoutine-Agent-Base: none assets')
    const spoof = git(root, 'rev-parse', 'HEAD')
    const notesBefore = git(root, 'ls-files', 'note', 'assets')
    for (const recordedRuns of [[], [{ runId: 'run_spoof', revision: git(root, 'rev-parse', 'HEAD^'), files: [] }], [{ runId: 'run_other', revision: spoof, files: [] }]]) {
      for (const dryRun of [true, false]) {
        expect(await revertAgentRunCommit({ runGit, root, revision: spoof, identity, recordedRuns, dryRun })).toMatchObject({ ok: false, code: 'not-recorded' })
      }
    }
    expect(git(root, 'rev-parse', 'HEAD')).toBe(spoof)
    expect(git(root, 'ls-files', 'note', 'assets')).toBe(notesBefore)
    expect(git(root, 'status', '--porcelain')).toBe('')
  })

  it('touches only paths the run changed: a base of none removes only files the commit added', async () => {
    write('note/note_c.md', 'created by the agent\n')
    // The trailers claim the whole note folder with no base; the commit itself only added note_c.
    const run = await runCommit([{ path: 'note', base: null }])
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    const recordedRuns = [{ runId: meta.runId, revision: run.revision, files: [{ status: 'A', path: 'note/note_c.md' }] }]
    expect(await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns, dryRun: true })).toMatchObject({ ok: true, files: ['note/note_c.md'] })
    expect(await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns })).toMatchObject({ ok: true, files: ['note/note_c.md'] })
    expect(existsSync(join(root, 'note/note_c.md'))).toBe(false)
    expect(readFileSync(join(root, 'note/note_keep.md'), 'utf8')).toBe('untouched\n')
    expect(readFileSync(join(root, 'note/note_d.md'), 'utf8')).toBe('# To be deleted\n')
  })

  it('never removes a file the commit only changed, even when its trailer claims no base', async () => {
    write('task/task_a.toml', 'name = "After"\n')
    const run = await runCommit([{ path: 'task/task_a.toml', base: null }])
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    const recordedRuns = [{ runId: meta.runId, revision: run.revision, files: [{ status: 'M', path: 'task/task_a.toml' }] }]
    expect(await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns })).toMatchObject({ ok: false, code: 'git', reason: 'The run changed no files.' })
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toBe('name = "After"\n')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(run.revision)
  })

  it('lists for the confirm every file with what the run did to it, and the author, changing nothing', async () => {
    const run = await simulateRun()
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    const head = git(root, 'rev-parse', 'HEAD')
    const probe = await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run), dryRun: true })
    expect(probe).toEqual({
      ok: true,
      revision: '',
      runId: 'run_3f9a2c',
      author: 'Poutine Test Mac',
      undo: false,
      files: ['assets/attachments/attachment_b/chart.png', 'note/note_c.md', 'note/note_d.md', 'task/task_a.toml'],
      changes: [
        { path: 'assets/attachments/attachment_b/chart.png', status: 'M' },
        { path: 'note/note_c.md', status: 'A' },
        { path: 'note/note_d.md', status: 'D' },
        { path: 'task/task_a.toml', status: 'M' },
      ],
    })
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(root, 'status', '--porcelain')).toBe('')
  })

  it('undoes a revert: the run\'s files come back as the run left them, and the undo is not revertable again', async () => {
    const run = await simulateRun()
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    const reverted = await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run) })
    if (!reverted.ok) throw new Error(reverted.reason)
    const probe = await revertAgentRunCommit({ runGit, root, revision: reverted.revision, identity, recordedRuns: recordedFor(run), dryRun: true })
    expect(probe).toMatchObject({ ok: true, undo: true, changes: expect.arrayContaining([{ path: 'note/note_c.md', status: 'D' }, { path: 'note/note_d.md', status: 'A' }]) })
    const undone = await revertAgentRunCommit({ runGit, root, revision: reverted.revision, identity, recordedRuns: recordedFor(run) })
    expect(undone).toMatchObject({ ok: true, undo: true, runId: 'run_3f9a2c' })
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toBe('name = "After"\n')
    expect(readFileSync(join(root, 'note/note_c.md'), 'utf8')).toBe('created by the agent\n')
    expect(existsSync(join(root, 'note/note_d.md'))).toBe(false)
    expect(git(root, 'rev-parse', 'HEAD^{tree}')).toBe(git(root, 'rev-parse', `${run.revision}^{tree}`))
    expect(git(root, 'log', '-1', '--format=%s')).toBe('restore: agent run run_3f9a2c')
    expect(await revertAgentRunCommit({ runGit, root, revision: git(root, 'rev-parse', 'HEAD'), identity, recordedRuns: recordedFor(run) })).toMatchObject({ ok: false, code: 'not-agent-run' })
    // An unrecorded run's revert is not undone either.
    expect(await revertAgentRunCommit({ runGit, root, revision: reverted.revision, identity, recordedRuns: [] })).toMatchObject({ ok: false, code: 'not-recorded', reason: expect.stringContaining('newest 2,000 runs') })
  })
})

describe('agent runs and syncs that commit mid-run (A2)', () => {
  it('keeps one run commit when a sync recorded some of the run\'s files, and revert restores those too', async () => {
    const base = git(root, 'rev-parse', 'HEAD')
    write('task/task_a.toml', 'name = "After"\n')
    commitAll('save: macos sync picked up a dirty file mid-run')
    write('note/note_c.md', 'created by the agent\n')
    const run = await runCommit(claimsAt(base, ['task/task_a.toml', 'note/note_c.md']))
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    expect(run.files).toEqual([{ status: 'A', path: 'note/note_c.md' }, { status: 'M', path: 'task/task_a.toml' }])
    const result = await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run) })
    expect(result).toMatchObject({ ok: true, files: ['note/note_c.md', 'task/task_a.toml'] })
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toBe('name = "Before"\r\n')
    expect(existsSync(join(root, 'note/note_c.md'))).toBe(false)
  })

  it('still records (and can revert) a run whose files a sync already committed', async () => {
    const base = git(root, 'rev-parse', 'HEAD')
    write('task/task_a.toml', 'name = "After"\n')
    commitAll('save: macos sync took everything')
    const run = await runCommit(claimsAt(base, ['task/task_a.toml']))
    if (!run.ok || !run.revision) throw new Error('expected an (empty) run commit')
    expect(parseAgentRunCommitSubject(git(root, 'log', '-1', '--format=%s'))).toMatchObject({ runId: 'run_3f9a2c' })
    expect(run.files).toEqual([{ status: 'M', path: 'task/task_a.toml' }])
    expect(await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run) })).toMatchObject({ ok: true })
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toBe('name = "Before"\r\n')
  })

  it('never reverts a user edit committed before the run claimed that file (per-file base)', async () => {
    const firstBase = git(root, 'rev-parse', 'HEAD')
    write('task/task_a.toml', 'name = "After"\n')
    write('note/note_keep.md', 'user edit before the agent touched this note\n')
    commitAll('save: macos user edit')
    const secondBase = git(root, 'rev-parse', 'HEAD')
    write('note/note_keep.md', 'agent rewrite\n')
    const run = await runCommit([{ path: 'task/task_a.toml', base: firstBase }, { path: 'note/note_keep.md', base: secondBase }])
    if (!run.ok || !run.revision) throw new Error('run commit failed')
    expect(await revertAgentRunCommit({ runGit, root, revision: run.revision, identity, recordedRuns: recordedFor(run) })).toMatchObject({ ok: true })
    expect(readFileSync(join(root, 'note/note_keep.md'), 'utf8')).toBe('user edit before the agent touched this note\n')
    expect(readFileSync(join(root, 'task/task_a.toml'), 'utf8')).toBe('name = "Before"\r\n')
  })
})

