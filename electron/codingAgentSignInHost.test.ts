import { chmodSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { itOnOs } from '../src/test/skipPolicy'
import { agentScratchPrefix, claudeScratchPrefix } from './agentScratchSweep'
import { createCodingAgentSignInHost } from './codingAgentSignInHost'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const token = `sk-ant-oat01-${'Host_Test-'.repeat(9)}AA`

function memoryStore() {
  const values = new Map<string, string>()
  return {
    values,
    has: async (name: string) => values.has(name),
    get: async (name: string) => values.get(name) ?? null,
    set: async (name: string, value: string) => { values.set(name, value) },
    delete: async (name: string) => { values.delete(name) },
  }
}

const signInScratch = () => readdirSync(tmpdir()).filter((name) => name.startsWith(agentScratchPrefix(claudeScratchPrefix)))

describe('coding-agent sign-in host (electron/codingAgentSignInHost.ts)', () => {
  itOnOs(['darwin'], 'Claude Code sign-in uses the Mac helper pty')('runs setup-token through the helper, opens the page it prints, writes the code, saves the token and removes its scratch', async () => {
    // A stand-in helper: prints the sign-in link the way setup-token does, reads one byte of the code, prints a token.
    const helper = join(temp.make('poutine-fake-helper-'), 'PoutineSandboxHelper')
    writeFileSync(helper, [
      '#!/bin/sh',
      'case "$1 $2" in "pty --runtime") ;; *) exit 9 ;; esac',
      "printf '\\033]8;;https://claude.com/cai/oauth/authorize?code=true&state=s\\007link\\033]8;;\\007\\r\\nPaste code here if prompted > '",
      'dd bs=1 count=1 2>/dev/null >/dev/null',
      `printf '\\r\\n\\033[38;5;220m${token}\\033[39m\\r\\n'`,
      'sleep 5',
    ].join('\n'))
    chmodSync(helper, 0o755)
    const store = memoryStore()
    const openBrowser = vi.fn(async () => undefined)
    const before = signInScratch()
    const host = createCodingAgentSignInHost({
      store,
      helper: () => helper,
      agentEnv: async () => ({}),
      networkEnv: async (env) => env,
      openBrowser,
    })
    await expect(host.signIn(1, 'claude-code')).resolves.toEqual({ ok: true, next: 'code' })
    expect(openBrowser).toHaveBeenCalledWith('https://claude.com/cai/oauth/authorize?code=true&state=s')
    await expect(host.submitCode(1, 'the-code')).resolves.toEqual({ ok: true })
    expect(store.values.get('codingAgentToken_claude-code')).toBe(token)
    await vi.waitFor(() => expect(signInScratch()).toEqual(before), { timeout: 5000 })
  })

  it('reads an exported Codex key without starting the CLI', async () => {
    const host = createCodingAgentSignInHost({
      store: memoryStore(),
      helper: () => '/nonexistent',
      agentEnv: async (agent): Promise<Record<string, string>> => (agent === 'codex' ? { OPENAI_API_KEY: 'sk-test' } : {}),
      networkEnv: async (env) => env,
      openBrowser: async () => undefined,
    })
    expect(await host.statusOf('codex')).toEqual({ agent: 'codex', state: 'signed-in', via: 'environment', variable: 'OPENAI_API_KEY', tokenSaved: false })
  })
})
