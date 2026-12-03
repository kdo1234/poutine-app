import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hardenedGitEnv } from './gitCommand'
import { gitTime, gitTimeIso } from '../src/domain/gitAndOsTime'
import { committableRelativePath, gitMsPerBatchedPath, gitPathspecCall, isChatKeptLocal, keepChatsLocal, parseVaultGitHistory, stageAndCommitPaths } from './workspaceGit'
import { defaultCommandTimeoutMs } from './commandRunner'
import { useTempDirs } from '../src/test/tempDirs'
import { gitBin } from '../scripts/lib/gitBin.mjs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-ws-git-', { until: 'all' })

function repoWithChat() {
  const root = temp.make('vault')
  const env = hardenedGitEnv(process.env)
  const git = (...args: string[]) => spawnSync(gitBin, args, { cwd: root, env, encoding: 'utf8' })
  expect(git('init', '-q').status).toBe(0)
  mkdirSync(join(root, 'chat'), { recursive: true })
  writeFileSync(join(root, 'chat/chat_a.json'), '{}\n')
  writeFileSync(join(root, 'note.md'), 'note\n')
  return { root, git }
}

describe('chats in a shared vault (.git/info/exclude)', () => {
  it("in a shared vault a chat file isn't staged, by name or by add --all", () => {
    const { root, git } = repoWithChat()
    expect(keepChatsLocal(root)).toBe(true)
    expect(isChatKeptLocal(root)).toBe(true)
    expect(committableRelativePath(root, 'chat/chat_a.json')).toBe('')
    expect(committableRelativePath(root, 'note.md')).toBe('note.md')
    // A forced add by name is refused by git itself; add --all skips it.
    expect(git('add', 'chat/chat_a.json').status).not.toBe(0)
    expect(git('add', '--all').status).toBe(0)
    expect(git('ls-files').stdout.split('\n').filter(Boolean)).toEqual(['note.md'])
  })

  it('in a personal vault it is', () => {
    const { root, git } = repoWithChat()
    expect(isChatKeptLocal(root)).toBe(false)
    expect(committableRelativePath(root, 'chat/chat_a.json')).toBe('chat/chat_a.json')
    expect(git('add', '--all').status).toBe(0)
    expect(git('ls-files').stdout.split('\n').filter(Boolean)).toEqual(['chat/chat_a.json', 'note.md'])
  })

  it('writes the line once, keeps the file\'s other lines, and needs a repository', () => {
    const { root } = repoWithChat()
    mkdirSync(join(root, '.git/info'), { recursive: true })
    writeFileSync(join(root, '.git/info/exclude'), '# mine\n*.tmp')
    keepChatsLocal(root)
    keepChatsLocal(root)
    expect(readFileSync(join(root, '.git/info/exclude'), 'utf8')).toBe('# mine\n*.tmp\n/chat/\n')
    expect(keepChatsLocal(temp.make('no-repo'))).toBe(false)
  })
})

describe('vault git history log', () => {
  it('reads commits and name-status files, and drops an empty revision', () => {
    const raw = [
      '',
      ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'aaaaaaa', '1791870929', 'Riley Example', 'Record history'].join('\x1f') + '\nM\tnote/history.md\nA\tdocs/a.md\nM',
      ['', 'bbbbbbb', '1', 'No One', 'skipped'].join('\x1f'),
    ].join('\x1e')
    expect(parseVaultGitHistory(raw)).toEqual([{
      revision: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      shortRevision: 'aaaaaaa',
      committedAt: gitTimeIso(gitTime(1791870929)),
      author: 'Riley Example',
      subject: 'Record history',
      changedFiles: [
        { status: 'M', path: 'note/history.md' },
        { status: 'A', path: 'docs/a.md' },
      ],
    }])
  })
})

describe('gitPathspecCall', () => {
  it('gives a call over many files time for each of them, and never less than any git call', () => {
    const many = Array.from({ length: 10_000 }, (_, index) => `note/${index}.md`)
    expect(gitPathspecCall(['note/a.md']).options.timeoutMs).toBe(defaultCommandTimeoutMs)
    expect(gitPathspecCall(many).options.timeoutMs).toBe(many.length * gitMsPerBatchedPath)
    expect(many.length * gitMsPerBatchedPath).toBeGreaterThan(defaultCommandTimeoutMs)
  })
})

describe('stageAndCommitPaths with a path git cannot match', () => {
  function repo() {
    const root = temp.make('vault')
    const env = hardenedGitEnv(process.env)
    const git = (...args: string[]) => spawnSync(gitBin, args, { cwd: root, env, encoding: 'utf8' })
    const run = async (cwd: string, args: string[], options?: { input?: Buffer | string }) => {
      const result = spawnSync(gitBin, args, { cwd, env, encoding: 'utf8', input: options?.input })
      return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr }
    }
    expect(git('init', '-q').status).toBe(0)
    const commit = (paths: string[]) => stageAndCommitPaths(run, root, { paths, stage: ['add'], commitArgs: ['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'save'] })
    const committed = () => git('log', '-1', '--name-status', '--format=').stdout.trim().split(/\r?\n/u)
    return { root, git, commit, committed }
  }

  it('commits the rest of a batch that names a file deleted before its first commit', async () => {
    const { root, commit, committed } = repo()
    writeFileSync(join(root, 'kept.md'), 'kept\n')

    expect(await commit(['deleted-before-commit.md', 'kept.md'])).toEqual({ ok: true, committed: true })
    expect(committed()).toEqual(['A\tkept.md'])
    expect(await commit(['deleted-before-commit.md'])).toEqual({ ok: true, committed: false })
  })

  it('still commits a removal that is already staged', async () => {
    const { root, git, commit, committed } = repo()
    writeFileSync(join(root, 'old.md'), 'old\n')
    expect(await commit(['old.md'])).toEqual({ ok: true, committed: true })
    expect(git('rm', '-q', 'old.md').status).toBe(0)

    expect(await commit(['old.md', 'never.md'])).toEqual({ ok: true, committed: true })
    expect(committed()).toEqual(['D\told.md'])
  })
})

describe('commitOsName', () => {
  it('names the desktop a save commit came from', async () => {
    const { commitOsName } = await import('./workspaceGit')
    expect(commitOsName('darwin')).toBe('macos')
    expect(commitOsName('win32')).toBe('windows')
    expect(commitOsName('linux')).toBe('linux')
  })
})
