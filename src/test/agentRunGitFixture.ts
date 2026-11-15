import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, beforeEach } from 'vitest'
import { agentRunCommitMessage } from '../domain/agentRunCommit'
import { commitAgentRunPaths, type AgentRunCommitResult, type AgentRunRecord, type GitRunner } from '../../electron/agentRunGit'
import { disposeCopiedGitRepos, freshGitCopy, gitRun, gitText } from '../../tests/gitText'
import { useTempDirs } from './tempDirs'

/**
 * Shared fixture of the agent-run git test files: a seeded template repo built once per file, and a
 * fresh copy per test. A file calls `setupAgentRunRepo()` once at file scope; the hooks and the repo
 * paths belong to that call, so no state lives in this module (the node project runs files with
 * `isolate: false`, one loaded module serving every file in a worker). Real git, because the code
 * under test is git.
 */
export const identity = { name: 'Poutine Test Mac', email: 'mac@poutine.local' }

export const runGit: GitRunner = gitRun

export const git = (root: string, ...args: string[]) => gitText(root, args)

export const binaryBefore = Uint8Array.from([0, 255, 1, 254, 10, 13, 10, 0, 128])

/** Registers this file's hooks and returns its repo paths and the helpers bound to them. */
export function setupAgentRunRepo() {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
  const temp = useTempDirs('poutine-', { until: 'all' })
  /** The current test's repo root; set by the `beforeEach` registered here. */
  const agentRun = { root: '', template: '' }

  function write(path: string, content: string | Uint8Array) {
    mkdirSync(dirname(join(agentRun.root, path)), { recursive: true })
    writeFileSync(join(agentRun.root, path), content)
  }

  function commitAll(message: string) {
    git(agentRun.root, 'add', '-A')
    git(agentRun.root, '-c', 'user.name=User', '-c', 'user.email=user@local', 'commit', '-q', '-m', message)
  }

  beforeAll(() => {
    agentRun.template = temp.make('poutine-agent-run-git-template-')
    agentRun.root = agentRun.template
    git(agentRun.root, 'init', '-q')
    write('task/task_a.toml', 'name = "Before"\r\n')
    write('assets/attachments/attachment_b/chart.png', binaryBefore)
    write('note/note_d.md', '# To be deleted\n')
    write('note/note_keep.md', 'untouched\n')
    commitAll('save: macos seed')
    agentRun.root = ''
  })

  beforeEach(() => {
    agentRun.root = freshGitCopy(agentRun.template, 'poutine-agent-run-git-')
  })

  disposeCopiedGitRepos(() => agentRun.template, () => agentRun.root)

  function runCommit(claims: Array<{ path: string; base: string | null }>, writes: ReadonlyMap<string, string | null> = new Map()) {
    return commitAgentRunPaths({ runGit, root: agentRun.root, claims, message: agentRunCommitMessage(meta, claims, writes), identity })
  }

  async function simulateRun() {
    const claims = claimsAt(git(agentRun.root, 'rev-parse', 'HEAD'))
    write('task/task_a.toml', 'name = "After"\n')
    write('assets/attachments/attachment_b/chart.png', Uint8Array.from([9, 9, 9]))
    write('note/note_c.md', 'created by the agent\n')
    rmSync(join(agentRun.root, 'note/note_d.md'))
    return runCommit(claims)
  }

  return { agentRun, write, commitAll, runCommit, simulateRun }
}

export const meta = { agentName: 'Poutine Agent', runId: 'run_3f9a2c', trigger: 'schedule' as const, routineId: 'routine_daily' }
const runPaths = ['task/task_a.toml', 'assets/attachments/attachment_b', 'note/note_c.md', 'note/note_d.md']

export function claimsAt(base: string | null, paths = runPaths) {
  return paths.map((path) => ({ path, base }))
}

/** This device's run log as it records a committed run (FR85: only recorded runs revert). */
export function recordedFor(run: AgentRunCommitResult): AgentRunRecord[] {
  return run.ok && run.revision ? [{ runId: meta.runId, revision: run.revision, files: run.files }] : []
}
