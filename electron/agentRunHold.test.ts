import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import contract from '../shared/contracts/agent-run-hold/cases.json' with { type: 'json' }
import { parseAgentRunCommitSubject } from '../src/domain/agentRunCommit'
import { commitAgentRunPaths, type GitRunner } from './agentRunGit'
import { agentRunHoldActive, agentRunHoldFileText, agentRunHoldRelativePath } from './agentRunHold'
import { createAgentRunRecorder } from './agentRunRecorder'
import { disposeCopiedGitRepos, freshGitCopy, gitRun, gitText } from '../tests/gitText'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

describe('agent run sync hold contract (shared with the Swift sync helper)', () => {
  it.each(contract.cases)('$name', ({ fileText, now, held }) => {
    expect(agentRunHoldActive(fileText, new Date(now))).toBe(held)
  })

  it('writes the file the helper reads', () => {
    expect(agentRunHoldRelativePath).toBe(contract.relativePath)
    const text = agentRunHoldFileText([{ runId: 'agentrun_a', expiresAt: '2026-09-27T03:30:00.000Z' }])
    expect(agentRunHoldActive(text, new Date('2026-09-27T03:00:00.000Z'))).toBe(true)
    expect(agentRunHoldActive(text, new Date('2026-09-27T03:31:00.000Z'))).toBe(false)
  })
})

const runGit: GitRunner = gitRun
const identity = { name: 'Poutine Mac', email: 'mac@poutine.local' }

const git = (root: string, ...args: string[]) => gitText(root, args)

let root = ''
let template = ''

beforeAll(() => {
  template = temp.make('poutine-agent-hold-template-')
  git(template, 'init', '-q')
  writeFileSync(join(template, 'seed.md'), 'seed\n')
  git(template, 'add', '-A')
  git(template, '-c', 'user.name=U', '-c', 'user.email=u@l', 'commit', '-q', '-m', 'seed')
})

beforeEach(() => {
  root = freshGitCopy(template, 'poutine-agent-hold-')
})

disposeCopiedGitRepos(() => template, () => root)

/** What the sync helper does at the start of every sync (LibGit2VaultRepository.commitLocalChanges). */
function helperSync(): 'deferred' | 'committed' | 'clean' {
  const holdPath = join(root, agentRunHoldRelativePath)
  if (existsSync(holdPath) && agentRunHoldActive(readFileSync(holdPath, 'utf8'), new Date())) return 'deferred'
  if (!git(root, 'status', '--porcelain')) return 'clean'
  git(root, 'add', '-A')
  git(root, '-c', 'user.name=Helper', '-c', 'user.email=h@l', 'commit', '-q', '-m', 'save: macos helper sync')
  return 'committed'
}

function vaultRecorder() {
  return createAgentRunRecorder({
    headRevision: async (vault) => git(vault, 'rev-parse', 'HEAD'),
    setHold: async (vault, runs) => {
      const path = join(vault, agentRunHoldRelativePath)
      if (runs.length === 0) rmSync(path, { force: true })
      else writeFileSync(path, agentRunHoldFileText(runs))
    },
    commitRun: (vault, claims, message) => commitAgentRunPaths({ runGit, root: vault, claims, message, identity }),
    appendLog: async () => undefined,
  })
}

describe('a sync during an agent run (A2)', () => {
  it('leaves exactly ONE commit containing all of the run\'s changes', async () => {
    const recorder = vaultRecorder()
    recorder.begin({ runId: 'agentrun_hold01', vaultRoot: root, trigger: 'chat', agentName: 'Poutine Agent', prompt: 'x' })
    await recorder.claim('agentrun_hold01', ['task/task_a.toml'])
    writeFileSync(join(root, 'seed.md'), 'seed\n')
    spawnSync('/bin/mkdir', ['-p', join(root, 'task')])
    writeFileSync(join(root, 'task/task_a.toml'), 'name = "first write"\n')
    expect(helperSync()).toBe('deferred')
    await recorder.claim('agentrun_hold01', ['task/task_b.toml'])
    writeFileSync(join(root, 'task/task_b.toml'), 'name = "second write"\n')
    expect(helperSync()).toBe('deferred')
    recorder.exited('agentrun_hold01', { code: 0 })
    await recorder.finish('agentrun_hold01')

    expect(existsSync(join(root, agentRunHoldRelativePath))).toBe(false)
    expect(helperSync()).toBe('clean')
    const touching = git(root, 'log', '--format=%s', '--', 'task').split('\n').filter(Boolean)
    expect(touching).toHaveLength(1)
    expect(parseAgentRunCommitSubject(at(touching, 0))).toMatchObject({ runId: 'agentrun_hold01' })
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()).toEqual(['task/task_a.toml', 'task/task_b.toml'])
  })

  it('only holds while a run has claimed files, and keeps other runs\' holds when one finishes', async () => {
    const recorder = vaultRecorder()
    recorder.begin({ runId: 'agentrun_read', vaultRoot: root, trigger: 'chat', agentName: 'A', prompt: 'x' })
    expect(helperSync()).toBe('clean')
    recorder.begin({ runId: 'agentrun_w1', vaultRoot: root, trigger: 'chat', agentName: 'A', prompt: 'x' })
    recorder.begin({ runId: 'agentrun_w2', vaultRoot: root, trigger: 'chat', agentName: 'A', prompt: 'x' })
    await recorder.claim('agentrun_w1', ['note/one.md'])
    await recorder.claim('agentrun_w2', ['note/two.md'])
    recorder.exited('agentrun_w1', { code: 0 })
    await recorder.finish('agentrun_w1')
    expect(helperSync()).toBe('deferred')
    recorder.exited('agentrun_w2', { code: 0 })
    await recorder.finish('agentrun_w2')
    expect(helperSync()).toBe('clean')
  })
})
