import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { GitRunner } from './agentRunGit'
import { disposeCopiedGitRepos, freshGitCopy } from '../tests/gitText'
import { hardenedGitEnv } from './gitCommand'
import { pendingMergePaths, snapshotCommitPlan } from './pendingMergeHold'
import { useTempDirs } from '../src/test/tempDirs'
import { gitBin } from '../scripts/lib/gitBin.mjs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const env = hardenedGitEnv(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.invalid' })
const runGit: GitRunner = async (root, args) => {
  const result = spawnSync(gitBin, ['-c', 'commit.gpgsign=false', ...args], { cwd: root, env, encoding: 'utf8' })
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr }
}
const git = async (root: string, ...args: string[]) => {
  const result = await runGit(root, args)
  if (result.code !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}
const write = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

let root = ''
let template = ''
let templatePeer = ''
disposeCopiedGitRepos(() => template, () => root)

beforeAll(async () => {
  template = temp.make('pending-merge-hold-template-')
  await git(template, 'init', '-q', '-b', 'main')
  write(template, 'task/shared.toml', 'title = "base"\n')
  write(template, 'task/local.toml', 'title = "mine"\n')
  await git(template, 'add', '-A')
  await git(template, 'commit', '-qm', 'base')
  const base = await git(template, 'rev-parse', 'HEAD')
  // The peer's commit: it changed shared.toml and added its own file.
  write(template, 'task/shared.toml', 'title = "peer"\n')
  write(template, 'task/peer.toml', 'title = "peer only"\n')
  await git(template, 'add', '-A')
  await git(template, 'commit', '-qm', 'peer')
  templatePeer = await git(template, 'rev-parse', 'HEAD')
  await git(template, 'update-ref', 'refs/poutine/pending-remotes/peer-b/main', templatePeer)
  await git(template, 'reset', '-q', '--hard', base)
  // Local work after the fork.
  write(template, 'task/local.toml', 'title = "mine, edited"\n')
  await git(template, 'commit', '-qam', 'local')
})

async function vaultWithPendingPeerBranch() {
  root = freshGitCopy(template, 'pending-merge-hold-')
  return templatePeer
}

describe('snapshotCommitPlan', () => {
  it('defers the whole snapshot while a merge is in progress', () => {
    expect(snapshotCommitPlan({ mergeInProgress: true, held: new Set(['task/peer.toml']), snapshotPaths: ['task/mine.toml'] })).toEqual({ action: 'defer' })
  })

  it('unstages merge-held paths and commits only the snapshot paths', () => {
    expect(snapshotCommitPlan({
      mergeInProgress: false,
      held: new Set(['task/peer.toml']),
      snapshotPaths: ['task/mine.toml', 'task/peer.toml'],
    })).toEqual({ action: 'commit', unstage: ['task/peer.toml'], paths: ['task/mine.toml'] })
  })

  it('skips a snapshot that has nothing of its own to commit', () => {
    expect(snapshotCommitPlan({ mergeInProgress: false, held: new Set(['task/peer.toml']), snapshotPaths: ['task/peer.toml'] })).toEqual({ action: 'skip' })
  })
})

describe('pendingMergePaths', () => {
  it('holds every path an unmerged pending peer branch changed, not local ones', async () => {
    await vaultWithPendingPeerBranch()
    expect([...await pendingMergePaths(runGit, root)].sort()).toEqual(['task/peer.toml', 'task/shared.toml'])
  })

  it('holds a path git would quote in a line-oriented diff', async () => {
    await vaultWithPendingPeerBranch()
    write(root, 'task/peer file.toml', 'title = "quoted"\n')
    await git(root, 'add', '-A')
    await git(root, 'commit', '-qm', 'peer space')
    const peer = await git(root, 'rev-parse', 'HEAD')
    await git(root, 'update-ref', 'refs/poutine/pending-remotes/peer-b/main', peer)
    const base = (await git(root, 'rev-parse', 'HEAD^')).trim()
    await git(root, 'reset', '-q', '--hard', base)
    expect([...(await pendingMergePaths(runGit, root))]).toEqual(['task/peer file.toml'])
  })

  it('refuses to report an empty hold when the pending refs cannot be listed', async () => {
    await vaultWithPendingPeerBranch()
    const failing: GitRunner = async () => ({ code: 1, stdout: '', stderr: 'git failed' })
    await expect(pendingMergePaths(failing, root)).rejects.toThrow(/pending sync merges/u)
  })

  it('holds nothing once the pending branch is merged, or with none', async () => {
    const peer = await vaultWithPendingPeerBranch()
    await git(root, 'merge', '-q', '--no-edit', '-X', 'theirs', peer)
    expect(await pendingMergePaths(runGit, root)).toEqual(new Set())
    await git(root, 'update-ref', '-d', 'refs/poutine/pending-remotes/peer-b/main')
    expect(await pendingMergePaths(runGit, root)).toEqual(new Set())
  })
})
