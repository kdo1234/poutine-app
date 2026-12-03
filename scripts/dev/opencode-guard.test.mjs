import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import plugin from '../../.opencode/plugins/poutine-guard.js'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { eventForTool, externalDirectoryProblems } from './opencode-guard.mjs'

const script = fileURLToPath(new URL('./opencode-guard.mjs', import.meta.url))

function run(call) {
  return spawnSync(process.execPath, [script], { input: JSON.stringify(call), encoding: 'utf8' })
}

describe('opencode guard', () => {
  it('sends a bash command through to the wait-loop guard', () => {
    expect(eventForTool('bash', { command: 'pkill -f node' })).toEqual({
      tool_input: { command: 'pkill -f node' },
    })
  })

  it('refuses pkill and allows git status', () => {
    const denied = run({ tool: 'bash', args: { command: 'pkill -f node' } })
    expect(denied.status).toBe(2)
    expect(denied.stderr).toMatch(/pkill/)
    const shell = run({ tool: 'shell', args: { command: 'pkill -f node' } })
    expect(shell.status).toBe(2)
    expect(shell.stderr).toMatch(/pkill/)
    expect(run({ tool: 'bash', args: { command: 'git status --short' } }).status).toBe(0)
  })

  it('refuses a patch that writes .git/hooks and a read of the real app data', () => {
    const patch = run({
      tool: 'apply_patch',
      args: { patchText: '*** Add File: .git/hooks/commit-msg\n+#!/bin/sh\n' },
    })
    expect(patch.status).toBe(2)
    expect(patch.stderr).toMatch(/\.git\/hooks/)
    const renamed = run({
      tool: 'patch',
      args: { patchText: '*** Add File: .git/hooks/commit-msg\n+#!/bin/sh\n' },
    })
    expect(renamed.status).toBe(2)
    expect(renamed.stderr).toMatch(/\.git\/hooks/)
    // The guard's own idea of the home folder: Windows sets no HOME.
    const home = homedir()
    const read = run({
      tool: 'read',
      args: { filePath: `${home}/Library/Application Support/Poutine/vault` },
    })
    expect(read.status).toBe(2)
    expect(read.stderr).toMatch(/Application Support\/Poutine/)
  })

  it('allows a source edit and ignores a tool with no command or path', () => {
    expect(run({ tool: 'edit', args: { filePath: 'src/App.tsx' } }).status).toBe(0)
    expect(eventForTool('grep', { pattern: 'foo' })).toBeNull()
    expect(run({ tool: 'grep', args: { pattern: 'foo' } }).status).toBe(0)
  })

  it('fails closed on input the wrapper cannot read', () => {
    const broken = spawnSync(process.execPath, [script], { input: '{', encoding: 'utf8' })
    expect(broken.status).toBe(2)
  })

  it('registers an execute.before hook that refuses a shell pkill', async () => {
    let hook
    await plugin.setup({
      tool: {
        hook: async (name, callback) => {
          expect(name).toBe('execute.before')
          hook = callback
        },
      },
    })
    expect(() => hook({ tool: 'shell', input: { command: 'pkill -f node' } })).toThrow(/pkill/)
    expect(hook({ tool: 'read', input: { path: 'src/App.tsx' } })).toBeUndefined()
  })

  it('the tracked opencode.json has no unsafe external_directory allow', () => {
    const config = JSON.parse(readFileSync(new URL('../../opencode.json', import.meta.url), 'utf8'))
    expect(externalDirectoryProblems(config)).toEqual([])
    expect(config.permission.external_directory).toEqual({ '*': 'deny' })
    expect(spawnSync(process.execPath, [script, '--check-config'], { encoding: 'utf8' }).status).toBe(0)
  })

  it('refuses an allow that starts with * or has a * before a separator, and {env:} patterns', () => {
    const bad = (rules) => externalDirectoryProblems({ permission: { external_directory: rules } })
    expect(bad({ '*/poutine-run/**': 'allow' })).toHaveLength(1)
    expect(bad({ '*': 'allow' })).toHaveLength(1)
    expect(bad({ '/home/*/run/**': 'allow' })).toHaveLength(1)
    expect(bad({ '{env:RUN}/**': 'allow' })).toHaveLength(1)
    expect(bad({ '{env:RUN}/**': 'deny' })).toHaveLength(1)
    expect(bad({ '*': 'deny', '/Users/example/poutine-run/**': 'allow' })).toEqual([])
  })
})
