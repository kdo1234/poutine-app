import { describe, expect, it, vi } from 'vitest'
import { gitPrerequisite, installCommandLineTools } from './gitPrerequisite'
import type { CommandResult } from './commandRunner'

type Run = (command: string, args: string[]) => Promise<CommandResult>

const result = (code: number) => ({ code, stdout: '', stderr: '' })

describe('git prerequisite (IN8)', () => {
  it.each([
    ['no Command Line Tools: git is never run (it would open Apple\'s dialog)', [1], false, ['xcode-select']],
    ['the tools but a broken git', [0, 1], false, ['xcode-select', 'git']],
    ['the tools and git', [0, 0], true, ['xcode-select', 'git']],
  ])('on a Mac with %s', async (_case, codes, available, commands) => {
    const run = vi.fn<Run>(async () => result(codes.shift() ?? 1))
    await expect(gitPrerequisite({ platform: 'darwin', run })).resolves.toEqual({ available })
    expect(run.mock.calls.map(([command]) => command)).toEqual(commands)
  })

  it('starts Apple\'s installer only when asked', () => {
    const run = vi.fn<Run>(async () => result(0))
    expect(installCommandLineTools({ run })).toEqual({ ok: true })
    expect(run).toHaveBeenCalledWith('xcode-select', ['--install'])
  })
})
