import { spawn, spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { itOnOs } from '../src/test/skipPolicy'
import repoGitCases from '../shared/contracts/git-lock-sweep/repo-git-cases.json' with { type: 'json' }
import { carriesRunMarker, darwinRepoGitOf, markedPids, mayWorkInRepo, processesCarryingRunMarker, procScan, repoGitOf, repoIdentity, scanOpenFiles } from './openFileHolders'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at';
import { until } from '../src/test/eventWaits'
import { gitBin } from '../scripts/lib/gitBin.mjs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

let root = ''
beforeEach(() => {
  root = temp.make('poutine-holders-')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Who has `file` open, from one scan (off the main thread on darwin). */
const holdersOf = async (file: string) => (await scanOpenFiles([file], root))?.holders[file] ?? null

describe('which processes have a file open (SD4), with no subprocess', () => {
  itOnOs(['darwin', 'linux', 'win32'], 'needs macOS, Linux, or Windows')('names this process while it holds the file open, and nobody after', async () => {
    const file = join(root, 'index.lock')
    writeFileSync(file, '')
    const fd = openSync(file, 'r+')
    try {
      expect(await holdersOf(file)).toContain(process.pid)
    } finally {
      closeSync(fd)
    }
    expect(await holdersOf(file)).toEqual([])
  })

  it('names another process that holds the file open (an external git)', async () => {
    const file = join(root, 'packed-refs.lock')
    writeFileSync(file, '')
    const holder = spawn(process.execPath, ['-e', 'require("node:fs").openSync(process.argv[1], "r"); setTimeout(() => {}, 30000)', file], { stdio: 'ignore' })
    try {
      let holders: number[] | null = []
      for (let tries = 0; tries < 40 && !holders?.includes(holder.pid ?? -1); tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        holders = await holdersOf(file)
      }
      expect(holders).toContain(holder.pid)
    } finally {
      holder.kill()
    }
  })

  it('reads Linux-style /proc: fd links, skipping processes it cannot read, and the gits working in the repository', async () => {
    const file = join(root, 'HEAD.lock')
    writeFileSync(file, '')
    const repo = join(root, 'vault')
    mkdirSync(join(repo, 'sub'), { recursive: true })
    const proc = join(root, 'proc')
    const fd = (pid: string, n: string, target: string) => {
      mkdirSync(join(proc, pid, 'fd'), { recursive: true })
      symlinkSync(target, join(proc, pid, 'fd', n))
    }
    const processEntry = (pid: string, name: string, state: string, cwd: string | null, commandLine = name) => {
      mkdirSync(join(proc, pid), { recursive: true })
      writeFileSync(join(proc, pid, 'stat'), `${pid} (${name}) ${state} 1 1 1`)
      if (cwd !== null) symlinkSync(cwd, join(proc, pid, 'cwd'))
      writeFileSync(join(proc, pid, 'cmdline'), `${commandLine}\0`)
      writeFileSync(join(proc, pid, 'environ'), 'HOME=/home/u\0')
    }
    fd('101', '3', file)
    writeFileSync(join(root, 'other'), '')
    fd('202', '4', join(root, 'other'))
    fd('202', '5', join(root, 'gone')) // a closed or unreadable fd
    mkdirSync(join(proc, '303')) // no fd directory: another user's process
    mkdirSync(join(proc, 'self'))
    processEntry('401', 'git', 'S', join(repo, 'sub')) // a git working in the vault
    processEntry('402', 'git', 'S', root, `git\0--git-dir=${repo}/.git\0update-ref`) // naming it
    processEntry('403', 'git-remote-http', 'S', null) // another user's: its cwd can't be followed
    processEntry('404', 'git', 'S', tmpdir()) // another repository
    processEntry('405', 'git', 'Z', repo) // a zombie
    processEntry('406', 'node', 'S', repo) // not git
    processEntry('407', 'git', 'S', null) // exits during the walk: a zombie by the time its start is read
    const scan = await procScan([file], repo, proc, (pid) => {
      if (pid === 407) writeFileSync(join(proc, '407', 'stat'), '407 (git) Z 1 1 1')
      return pid * 10
    })
    expect(scan?.holders).toEqual({ [file]: [101] })
    expect(scan?.repoGits).toEqual([401, 402, 403].map((pid) => ({ pid, startSeconds: pid * 10 })))
    expect(await procScan([file], repo, join(root, 'missing'))).toBeNull()
  })

  // TS half of shared/contracts/git-lock-sweep/repo-git-cases.json (Swift: LanFaultInjectionTests.swift).
  it.each(repoGitCases.cases)('a git may be working in the vault when $name: $works', ({ cwd, commandLine, works }) => {
    const vault = join(root, 'vault')
    for (const dir of ['vault/.git/worktrees/wt', 'vault/.git/worktrees/wt-rel', 'vault-2', 'elsewhere', 'wt', 'wt-rel']) mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(vault, '.git/worktrees/wt/gitdir'), `${join(root, 'wt')}/.git\n`)
    writeFileSync(join(vault, '.git/worktrees/wt-rel/gitdir'), '../../../../wt-rel/.git\n')
    symlinkSync(vault, join(root, 'link'))
    const repo = repoIdentity(vault)
    expect(repo?.roots).toHaveLength(3)
    const facts = {
      cwd: cwd === null ? null : join(root, cwd),
      commandLine: commandLine === null ? null : Buffer.from(commandLine.replaceAll('<vault>', vault).replaceAll('<root>', root)),
    }
    expect(repo && mayWorkInRepo(facts, repo)).toBe(works)
    expect(repo && repoGitOf(7, facts, 1, true, repo) !== null).toBe(works)
  })

  it.each([
    { name: 'it exited during the walk, its working directory unread', cwd: null, commandLine: 'git', start: 1, works: false },
    { name: 'it exited during the walk, its command line unread', cwd: 'elsewhere', commandLine: null, start: 1, works: false },
    { name: 'it exited during the walk, its start unread', cwd: 'vault', commandLine: 'git', start: null, works: false },
    { name: 'it exited after the walk read it in the vault', cwd: 'vault', commandLine: 'git', start: 1, works: true },
  ])('a git that exited during the walk counts as working in the vault when $name: $works', ({ cwd, commandLine, start, works }: { cwd: string | null; commandLine: string | null; start: number | null; works: boolean }) => {
    const vault = join(root, 'vault')
    for (const dir of ['vault/.git', 'elsewhere']) mkdirSync(join(root, dir), { recursive: true })
    const repo = repoIdentity(vault)
    const facts = { cwd: cwd === null ? null : join(root, cwd), commandLine: commandLine === null ? null : Buffer.from(commandLine) }
    expect(repo && repoGitOf(7, facts, start, false, repo) !== null).toBe(works)
  })

  // Measured on a Mac walking beside short gits: a git partway through exit fails its reads while
  // kill(pid, 0) still answers, until its parent reaps it; its path fails too.
  it.each([
    { name: 'partway through exit, kill still answering and its path gone', pathAfterFacts: null, facts: { cwd: null, commandLine: null }, start: null, counted: false },
    { name: 'partway through exit, only its command line unread', pathAfterFacts: null, facts: { cwd: '/elsewhere', commandLine: null }, start: null, counted: false },
    { name: 'another user\'s, its facts unread and its path readable', pathAfterFacts: 'git', facts: { cwd: null, commandLine: null }, start: 1, counted: true },
  ])('the darwin walk counts a git $name: $counted', ({ pathAfterFacts, facts, start, counted }) => {
    const repo = repoIdentity(root)
    const names = ['git', pathAfterFacts]
    const reads = {
      executableName: () => names.shift() ?? null,
      facts: () => ({ cwd: facts.cwd, commandLine: facts.commandLine === null ? null : Buffer.from(facts.commandLine) }),
      startSeconds: () => start,
      pidExists: () => true,
    }
    expect(repo && darwinRepoGitOf(7, reads, repo) !== null).toBe(counted)
  })

  it('the darwin walk reads no facts of a process that is not git', () => {
    const repo = repoIdentity(root)
    const unread = () => { throw new Error('read') }
    expect(repo && darwinRepoGitOf(7, { executableName: () => 'node', facts: unread, startSeconds: unread, pidExists: unread }, repo)).toBeNull()
  })

  itOnOs(['darwin', 'linux', 'win32'], 'needs macOS, Linux, or Windows')('names a live git working in the repository, and not one working elsewhere', async () => {
    const repo = join(root, 'vault')
    const elsewhere = join(root, 'elsewhere')
    for (const dir of [repo, elsewhere]) spawnSync(gitBin, ['init', '-q', dir])
    const gits = [repo, elsewhere].map((cwd) => spawn(gitBin, ['cat-file', '--batch'], { cwd, stdio: ['pipe', 'ignore', 'ignore'] }))
    try {
      await new Promise((resolve) => setTimeout(resolve, 200))
      const pids = (await scanOpenFiles([join(repo, '.git', 'HEAD')], repo))?.repoGits.map((git) => git.pid)
      expect(pids).toContain(at(gits, 0).pid)
      expect(pids).not.toContain(at(gits, 1).pid)
    } finally {
      // Windows cannot remove a directory a process still has as its working directory.
      await Promise.all(gits.map((git) => new Promise<void>((resolve) => {
        if (git.exitCode !== null || git.signalCode !== null) return resolve()
        git.once('exit', () => resolve())
        git.kill()
      })))
    }
  })
})

describe('the run marker', () => {
  // KERN_PROCARGS2 as darwin returns it: argc, the executable path, padding NULs, argv, then the environment.
  const procArgs = (argv: string[], environment: string[]) => Buffer.concat([Buffer.from([argv.length, 0, 0, 0]), Buffer.from(['/bin/sleep', '', ...argv, ...environment].join('\0') + '\0')])
  const recorded = [
    { pid: 301, commandLine: procArgs(['sleep', '60'], ['PATH=/usr/bin', 'POUTINE_RUN_MARK=run-1']) },
    { pid: 302, commandLine: procArgs(['sleep', '60'], ['POUTINE_RUN_MARK=run-10']) },
    { pid: 303, commandLine: procArgs(['sleep', '60'], ['POUTINE_RUN_MARK=run-2']) },
    { pid: 304, commandLine: procArgs(['sleep', '60'], ['PATH=/usr/bin']) },
    { pid: 305, commandLine: null },
    { pid: 306, commandLine: procArgs(['sleep', '60'], ['XPOUTINE_RUN_MARK=run-1']) },
    { pid: 307, commandLine: procArgs(['sleep', '60'], ['POUTINE_RUN_MARK=run-1']) },
  ]

  it('matches the exact entry only, never a longer id, another run, a suffixed name or an unreadable process', () => {
    expect(markedPids(recorded, 'run-1', 307)).toEqual([301])
    expect(markedPids(recorded, 'run-1', 0)).toEqual([301, 307])
    expect(markedPids(recorded, 'run-2', 0)).toEqual([303])
    expect(carriesRunMarker(Buffer.from('POUTINE_RUN_MARK=\0'), '')).toBe(false)
  })

  it('reads a Linux-style /proc and skips this process, unreadable environments and other platforms', () => {
    const proc = join(temp.make('poutine-proc-marker-'), 'proc')
    for (const { pid, commandLine } of recorded) {
      mkdirSync(join(proc, String(pid)), { recursive: true })
      if (commandLine) writeFileSync(join(proc, String(pid), 'environ'), commandLine)
    }
    mkdirSync(join(proc, 'self'))
    expect(processesCarryingRunMarker('run-1', { platform: 'linux', procRoot: proc, ownPid: 307 })).toEqual([301])
    expect(processesCarryingRunMarker('run-1', { platform: 'win32', procRoot: proc })).toEqual([])
  })

  itOnOs(['darwin', 'linux'], 'needs macOS or Linux')('finds a live process by the marker in its real environment, on this platform', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { env: { ...process.env, POUTINE_RUN_MARK: 'live-run-test' }, stdio: 'ignore' })
    try {
      // A freshly spawned child shows no environment until its exec has finished. A program in a SIP-protected
      // folder (/bin/sleep) never shows it on macOS, so the child is this test's own node binary.
      await until(() => processesCarryingRunMarker('live-run-test').length > 0)
      expect(processesCarryingRunMarker('live-run-test')).toEqual([child.pid])
      expect(processesCarryingRunMarker('live-run-test-other')).toEqual([])
    } finally {
      child.kill('SIGKILL')
    }
  })
})
