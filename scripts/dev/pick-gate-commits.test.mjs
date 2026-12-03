import { spawnSync } from 'node:child_process'
import { bashBin, unixToolEnv } from '../lib/systemBins.mjs'
import { gitBin } from '../lib/gitBin.mjs'
import { existsSync, rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { hardenedGitEnv } from '../../electron/gitCommand.ts'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const script = resolve(import.meta.dirname, 'pick-gate-commits.sh')
const root = temp.make('pick-gate-')
afterAll(() => rmSync(root, { recursive: true, force: true }))
const env = unixToolEnv(hardenedGitEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }))
const git = (cwd, ...args) => spawnSync(gitBin, args, { cwd, env, encoding: 'utf8' })
const commit = (cwd, file, text, msg) => { writeFileSync(join(cwd, file), text); git(cwd, 'add', file); git(cwd, 'commit', '-q', '-m', msg); return git(cwd, 'rev-parse', 'HEAD').stdout.trim() }
const pick = (cwd, list) => spawnSync(bashBin, [script, list], { cwd, env, encoding: 'utf8' })

describe('pick-gate-commits.sh', () => {
  it('picks a missing commit, skips one present under another hash, and stops on a real conflict', () => {
    const repo = join(root, 'repo')
    git(root, 'init', '-q', '-b', 'main', repo)
    commit(repo, 'base.txt', 'base\n', 'base')
    git(repo, 'checkout', '-q', '-b', 'gate')
    const missing = commit(repo, 'gate.txt', 'gate\n', 'fix: gate speedup')
    const dup = commit(repo, 'dup.txt', 'dup\n', 'fix: already here')
    const clash = commit(repo, 'base.txt', 'gate side\n', 'fix: clashing change')
    git(repo, 'checkout', '-q', 'main')
    git(repo, 'checkout', '-q', '-b', 'work')
    commit(repo, 'dup.txt', 'dup\n', 'fix: already here')
    commit(repo, 'base.txt', 'work side\n', 'work edits base')
    const list = join(root, 'list.txt')

    writeFileSync(list, `# comment\n${missing} gate speedup\n${dup} already here\n`)
    const ok = pick(repo, list)
    expect(ok.status).toBe(0)
    expect(ok.stdout).toContain('picked')
    expect(ok.stdout).toContain('fix: gate speedup')
    expect(ok.stdout).not.toContain('fix: already here')
    expect(ok.stdout).toContain('gate commits up to date')
    expect(existsSync(join(repo, 'gate.txt'))).toBe(true)

    writeFileSync(list, `${clash} clash\n`)
    const conflict = pick(repo, list)
    expect(conflict.status).toBe(1)
    expect(conflict.stdout).toContain('CONFLICT picking')
    expect(existsSync(join(repo, '.git', 'CHERRY_PICK_HEAD'))).toBe(true)

    // A second run during that unresolved pick refuses and leaves the pick (and its conflict) in place.
    const during = pick(repo, list)
    expect(during.status).toBe(2)
    expect(during.stderr).toContain('CHERRY_PICK_HEAD is in progress')
    expect(existsSync(join(repo, '.git', 'CHERRY_PICK_HEAD'))).toBe(true)
  })

  it('refuses with staged changes and leaves them staged', () => {
    const repo = join(root, 'staged')
    git(root, 'init', '-q', '-b', 'main', repo)
    commit(repo, 'base.txt', 'base\n', 'base')
    git(repo, 'checkout', '-q', '-b', 'gate')
    const gate = commit(repo, 'gate.txt', 'gate\n', 'fix: gate speedup')
    git(repo, 'checkout', '-q', 'main')
    writeFileSync(join(repo, 'mine.txt'), 'my work\n')
    git(repo, 'add', 'mine.txt')
    const list = join(root, 'staged-list.txt')
    writeFileSync(list, `${gate}\n`)
    const refused = pick(repo, list)
    expect(refused.status).toBe(2)
    expect(refused.stderr).toContain('staged changes')
    expect(git(repo, 'diff', '--cached', '--name-only').stdout.trim()).toBe('mine.txt')
    expect(existsSync(join(repo, 'gate.txt'))).toBe(false)
  })

  it('exits 64 without a readable list file', () => {
    expect(pick(root, join(root, 'nope.txt')).status).toBe(64)
  })
})
