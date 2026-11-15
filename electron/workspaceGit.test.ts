import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hardenedGitEnv } from './gitCommand'
import { gitTime, gitTimeIso } from '../src/domain/gitAndOsTime'
import { committableRelativePath, isChatKeptLocal, keepChatsLocal, parseVaultGitHistory } from './workspaceGit'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-ws-git-', { until: 'all' })

function repoWithChat() {
  const root = temp.make('vault')
  const env = hardenedGitEnv(process.env)
  const git = (...args: string[]) => spawnSync('/usr/bin/git', args, { cwd: root, env, encoding: 'utf8' })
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
