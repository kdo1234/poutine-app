import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

describe('runCommand child windows', () => {
  let spawn: typeof import('node:child_process').spawn
  let runCommand: typeof import('./commandRunner').runCommand

  // The node project's files share loaded modules: a runner another file loaded first would keep the real spawn.
  beforeAll(async () => {
    vi.resetModules()
    ;({ spawn } = await import('node:child_process'))
    ;({ runCommand } = await import('./commandRunner'))
  })

  beforeEach(() => {
    vi.mocked(spawn).mockClear()
  })

  it('hides the child console so spawning from the GUI process does not stall the window', async () => {
    const result = await runCommand(process.execPath, ['-e', 'process.exit(0)'])
    expect(result.code).toBe(0)
    expect(spawn).toHaveBeenCalledWith(process.execPath, ['-e', 'process.exit(0)'], expect.objectContaining({ windowsHide: true }))
  })
})
