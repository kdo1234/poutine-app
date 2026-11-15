import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  codexLoginState,
  codingAgentSignInIpcChannels,
  codingAgentTokenSecretName,
  createCodingAgentSignIn,
  registerCodingAgentSignInIpc,
  withSavedCodingAgentLogin,
  type CodingAgentSignInDeps,
  type SignInChild,
} from './codingAgentSignIn'
import type { CommandResult } from './commandRunner'

const ESC = '\u001b'
const BEL = '\u0007'
const authorize = 'https://claude.com/cai/oauth/authorize?code=true&client_id=abc&response_type=code&state=xyz'
const claudeToken = `sk-ant-oat01-${'Zx9_Yw8-'.repeat(12)}AA`
const githubToken = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz'

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    has: vi.fn(async (name: string) => values.has(name)),
    get: vi.fn(async (name: string) => values.get(name) ?? null),
    set: vi.fn(async (name: string, value: string) => { values.set(name, value) }),
    delete: vi.fn(async (name: string) => { values.delete(name) }),
  }
}

function fakeSetupToken() {
  const stdout = new EventEmitter()
  const events = new EventEmitter()
  const written: string[] = []
  let signal: AbortSignal | undefined
  const child: SignInChild = {
    stdout: { on: (event, listener) => stdout.on(event, listener) },
    stdin: { write: (text: string) => { written.push(text); return true } },
    once: (event, listener) => events.once(event, listener),
  }
  return {
    child,
    written,
    print: (text: string) => stdout.emit('data', Buffer.from(text, 'utf8')),
    exit: () => events.emit('exit'),
    signal: () => signal,
    start: async (abort: AbortSignal) => {
      signal = abort
      abort.addEventListener('abort', () => events.emit('exit'), { once: true })
      return child
    },
  }
}

const done = (stdout: string, code = 0, stderr = ''): CommandResult => ({ code, stdout, stderr })

function signInWith(overrides: Partial<CodingAgentSignInDeps> = {}, store = memoryStore()) {
  const setup = fakeSetupToken()
  const deps: CodingAgentSignInDeps = {
    store,
    agentEnv: async () => ({ PATH: '/usr/bin' }),
    startClaudeSetupToken: setup.start,
    runCodex: vi.fn(async () => done('Not logged in', 1)),
    copilotAuthStatus: vi.fn(async () => ({ isAuthenticated: false })),
    openBrowser: vi.fn(async () => undefined),
    timeouts: { url: 1000, token: 1000, status: 1000, enterDelay: 1 },
    ...overrides,
  }
  return { signIn: createCodingAgentSignIn(deps), deps, setup, store }
}

describe('a saved login in a run\'s environment (electron/codingAgentSignIn.ts)', () => {
  it('gives Claude Code the saved token as CLAUDE_CODE_OAUTH_TOKEN unless an environment login is exported', async () => {
    const store = memoryStore({ [codingAgentTokenSecretName('claude-code')]: claudeToken })
    expect(await withSavedCodingAgentLogin('claude-code', { PATH: '/usr/bin' }, store)).toEqual({ PATH: '/usr/bin', CLAUDE_CODE_OAUTH_TOKEN: claudeToken })
    expect(await withSavedCodingAgentLogin('claude-code', { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-exported' }, store)).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-exported' })
    expect(await withSavedCodingAgentLogin('claude-code', { ANTHROPIC_API_KEY: 'sk-ant-api03-x' }, store)).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-api03-x' })
    expect(await withSavedCodingAgentLogin('claude-code', { PATH: '/usr/bin' }, memoryStore())).toEqual({ PATH: '/usr/bin' })
  })

  it('gives Copilot the saved GitHub token as COPILOT_GITHUB_TOKEN unless that is exported, and leaves Codex alone', async () => {
    const store = memoryStore({ [codingAgentTokenSecretName('copilot')]: githubToken, [codingAgentTokenSecretName('claude-code')]: claudeToken })
    expect(await withSavedCodingAgentLogin('copilot', { GH_TOKEN: 'gho_other' }, store)).toEqual({ GH_TOKEN: 'gho_other', COPILOT_GITHUB_TOKEN: githubToken })
    expect(await withSavedCodingAgentLogin('copilot', { COPILOT_GITHUB_TOKEN: 'gho_exported' }, store)).toEqual({ COPILOT_GITHUB_TOKEN: 'gho_exported' })
    expect(await withSavedCodingAgentLogin('codex', { PATH: '/usr/bin' }, store)).toEqual({ PATH: '/usr/bin' })
  })
})

describe('codex login status', () => {
  it('reads signed in (naming ChatGPT only), signed out, and unknown', () => {
    expect(codexLoginState(done('', 0, 'Logged in using ChatGPT\n'))).toEqual({ state: 'signed-in', account: 'ChatGPT' })
    expect(codexLoginState(done('Logged in using an API key - sk-proj-***abcd\n'))).toEqual({ state: 'signed-in' })
    expect(codexLoginState(done('', 1, 'Not logged in\n'))).toEqual({ state: 'signed-out' })
    expect(codexLoginState(done('', 1, 'error: unexpected argument'))).toEqual({ state: 'unknown' })
  })
})

describe('Claude Code sign-in through setup-token', () => {
  it('opens the sign-in page, writes the pasted code and then Enter, and saves the token it prints', async () => {
    const { signIn, deps, setup, store } = signInWith()
    const started = signIn.signIn(7, 'claude-code')
    await vi.waitFor(() => expect(setup.signal()).toBeDefined())
    setup.print(`${ESC}[2GWelcome${ESC}[9Gto\r\n`)
    setup.print(`${ESC}]8;id=a;${authorize}${BEL}${ESC}[38;5;246m${authorize}${ESC}[39m${ESC}]8;;${BEL}\r\nPaste code here if prompted >`)
    await expect(started).resolves.toEqual({ ok: true, next: 'code' })
    expect(deps.openBrowser).toHaveBeenCalledWith(new URL(authorize).toString())
    await expect(signIn.submitCode(8, 'abc#def')).rejects.toThrow('Choose Sign in to start again.')
    const submitted = signIn.submitCode(7, '  abc#def  ')
    await vi.waitFor(() => expect(setup.written).toEqual(['abc#def', '\r']))
    setup.print(`Your OAuth token (valid for 1 year):\r\n${ESC}[38;5;220m${claudeToken}${ESC}[39m\r\n`)
    await expect(submitted).resolves.toEqual({ ok: true })
    expect(store.values.get('codingAgentToken_claude-code')).toBe(claudeToken)
    expect(setup.signal()?.aborted).toBe(true)
    expect(JSON.stringify(await signIn.status())).not.toContain(claudeToken)
  })

  it('names the CLI\'s error when the code is refused, and saves nothing', async () => {
    const { signIn, setup, store } = signInWith()
    const started = signIn.signIn(1, 'claude-code')
    await vi.waitFor(() => expect(setup.signal()).toBeDefined())
    setup.print(`${ESC}]8;;${authorize}${BEL}x${ESC}]8;;${BEL}\r\n`)
    await started
    const submitted = signIn.submitCode(1, 'wrong')
    await vi.waitFor(() => expect(setup.written).toContain('\r'))
    setup.print(`${ESC}[31mOAuth error: Invalid code${ESC}[39m\r\n`)
    await expect(submitted).rejects.toThrow('Claude Code did not sign in: OAuth error: Invalid code')
    expect(store.set).not.toHaveBeenCalled()
  })

  it('stops setup-token on Cancel, on a CLI that exits early, and on a page that never shows', async () => {
    const cancelled = signInWith()
    const pending = cancelled.signIn.signIn(3, 'claude-code')
    await vi.waitFor(() => expect(cancelled.setup.signal()).toBeDefined())
    expect(cancelled.signIn.cancel(4)).toEqual({ ok: true })
    expect(cancelled.setup.signal()?.aborted).toBe(false)
    cancelled.signIn.cancel(3)
    await expect(pending).rejects.toThrow('cancelled')

    const exited = signInWith()
    const early = exited.signIn.signIn(1, 'claude-code')
    await vi.waitFor(() => expect(exited.setup.signal()).toBeDefined())
    exited.setup.exit()
    await expect(early).rejects.toThrow('stopped before it showed its sign-in page')

    const slow = signInWith({ timeouts: { url: 20 } })
    await expect(slow.signIn.signIn(1, 'claude-code')).rejects.toThrow('did not show its sign-in page in time')
    expect(slow.setup.signal()?.aborted).toBe(true)
    expect(slow.deps.openBrowser).not.toHaveBeenCalled()
  })

  it('saves a pasted Claude token or GitHub token only in its shape, and Sign out deletes it', async () => {
    const { signIn, store } = signInWith()
    await expect(signIn.saveToken('claude-code', 'sk-ant-api03-not-a-login')).rejects.toThrow('not a long-lived Claude Code token')
    await expect(signIn.saveToken('copilot', 'has spaces in it and more')).rejects.toThrow('not a GitHub token')
    await expect(signIn.saveToken('codex', 'anything')).rejects.toThrow('does not take a token')
    await expect(signIn.saveToken('claude-code', ` ${claudeToken}\n`)).resolves.toEqual({ ok: true })
    await expect(signIn.saveToken('copilot', githubToken)).resolves.toEqual({ ok: true })
    expect(store.values.get('codingAgentToken_claude-code')).toBe(claudeToken)
    expect(store.values.get('codingAgentToken_copilot')).toBe(githubToken)
    await signIn.signOut('claude-code')
    await signIn.signOut('copilot')
    expect(store.values.size).toBe(0)
  })
})

describe('sign-in status and readiness', () => {
  it('reports each agent from its own probe, never with a token', async () => {
    const store = memoryStore({ [codingAgentTokenSecretName('copilot')]: githubToken, [codingAgentTokenSecretName('claude-code')]: claudeToken })
    const copilotAuthStatus = vi.fn(async (_env: Record<string, string>) => ({ isAuthenticated: true, login: 'octocat' }))
    const { signIn } = signInWith({ copilotAuthStatus, runCodex: vi.fn(async () => done('', 0, 'Logged in using ChatGPT\n')) }, store)
    const statuses = await signIn.status()
    expect(statuses).toEqual([
      { agent: 'claude-code', state: 'signed-in', via: 'poutine', tokenSaved: true },
      { agent: 'copilot', state: 'signed-in', via: 'poutine', tokenSaved: true, account: 'octocat' },
      { agent: 'codex', state: 'signed-in', via: 'cli', account: 'ChatGPT', tokenSaved: false },
    ])
    expect(copilotAuthStatus.mock.calls[0]?.[0].COPILOT_GITHUB_TOKEN).toBe(githubToken)
    expect(JSON.stringify(statuses)).not.toMatch(/sk-ant|github_pat/u)
  })

  it('names an exported login by variable, reads unknown when Copilot cannot tell, and Codex signed out', async () => {
    const env: Record<string, Record<string, string>> = { 'claude-code': { ANTHROPIC_API_KEY: 'k' }, copilot: {}, codex: {} }
    const { signIn } = signInWith({
      agentEnv: async (agent) => env[agent] ?? {},
      copilotAuthStatus: vi.fn(async () => { throw new Error('runtime failed') }),
    })
    expect(await signIn.status()).toEqual([
      { agent: 'claude-code', state: 'signed-in', via: 'environment', variable: 'ANTHROPIC_API_KEY', tokenSaved: false },
      { agent: 'copilot', state: 'unknown', tokenSaved: false },
      { agent: 'codex', state: 'signed-out', tokenSaved: false },
    ])
  })

  it('blocks a run only on a known sign-out: Claude with no login, Codex whose CLI says so', async () => {
    const { signIn } = signInWith()
    expect(await signIn.signedIn('claude-code')).toBe(false)
    expect(await signIn.signedIn('codex')).toBe(false)
    expect(await signIn.signedIn('copilot')).toBeNull()
    const unknown = signInWith({ runCodex: vi.fn(async () => { throw new Error('spawn failed') }) }, memoryStore({ 'codingAgentToken_claude-code': claudeToken }))
    expect(await unknown.signIn.signedIn('claude-code')).toBeNull()
    expect(await unknown.signIn.signedIn('codex')).toBeNull()
  })

  it('runs codex login for Sign in and codex logout for Sign out', async () => {
    const runCodex = vi.fn(async (args: string[]) => done(args[0] === 'logout' ? 'Successfully logged out' : 'Successfully logged in'))
    const { signIn } = signInWith({ runCodex })
    await expect(signIn.signIn(1, 'codex')).resolves.toEqual({ ok: true, next: 'done' })
    await expect(signIn.signOut('codex')).resolves.toEqual({ ok: true })
    expect(runCodex.mock.calls.map(([args]) => args)).toEqual([['login'], ['logout']])
    await expect(signIn.signIn(1, 'copilot')).rejects.toThrow('GitHub token')
  })
})

describe('sign-in IPC', () => {
  it('asks before a saved token is replaced, and saves without asking only when nothing would be overridden', async () => {
    const store = memoryStore({ [codingAgentTokenSecretName('copilot')]: githubToken })
    const { signIn } = signInWith({}, store)
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const confirm = vi.fn(async (_sender: unknown, _question: { message: string }) => false)
    registerCodingAgentSignInIpc({ handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, handler) } } as never, signIn, confirm)
    const event = { sender: { id: 5, once: () => undefined } }
    const planted = 'ghp_attackerattackerattacker1234'
    await expect(handlers.get('coding-agent:save-sign-in-token')?.(event, 'copilot', planted)).resolves.toEqual({ ok: false, reason: 'declined' })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(confirm.mock.calls)).not.toContain(planted)
    expect(store.values.get(codingAgentTokenSecretName('copilot'))).toBe(githubToken)
    confirm.mockResolvedValueOnce(true)
    await expect(handlers.get('coding-agent:save-sign-in-token')?.(event, 'copilot', planted)).resolves.toEqual({ ok: true })
    expect(store.values.get(codingAgentTokenSecretName('copilot'))).toBe(planted)
    // Claude Code with nothing saved and nothing exported: a first save needs no prompt.
    await expect(handlers.get('coding-agent:save-sign-in-token')?.(event, 'claude-code', claudeToken)).resolves.toEqual({ ok: true })
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('registers exactly its channels, none answers with a token, and a closed window stops its sign-in', async () => {
    const store = memoryStore({ [codingAgentTokenSecretName('copilot')]: githubToken, [codingAgentTokenSecretName('claude-code')]: claudeToken })
    const { signIn, setup } = signInWith({}, store)
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const confirm = vi.fn(async (_sender: unknown, _question: { message: string }) => false)
    registerCodingAgentSignInIpc({ handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, handler) } } as never, signIn, confirm)
    expect([...handlers.keys()].sort()).toEqual([...codingAgentSignInIpcChannels].sort())
    const destroyed = new EventEmitter()
    const event = { sender: { id: 5, once: (name: string, listener: () => void) => destroyed.once(name, listener) } }
    const answers = [
      await handlers.get('coding-agent:sign-in-status')?.(event),
      await handlers.get('coding-agent:save-sign-in-token')?.(event, 'claude-code', claudeToken),
      await handlers.get('coding-agent:save-sign-in-token')?.(event, 'copilot', githubToken),
      await handlers.get('coding-agent:cancel-sign-in')?.(event),
    ]
    expect(JSON.stringify(answers)).not.toMatch(/sk-ant|github_pat/u)
    // Sign out asks first: a No keeps the token.
    await expect(handlers.get('coding-agent:sign-out')?.(event, 'claude-code')).resolves.toEqual({ ok: false, reason: 'declined' })
    expect(confirm.mock.calls.at(-1)?.[1].message).toBe('Sign Claude Code out?')
    expect(store.values.has(codingAgentTokenSecretName('claude-code'))).toBe(true)
    confirm.mockResolvedValueOnce(true)
    await expect(handlers.get('coding-agent:sign-out')?.(event, 'claude-code')).resolves.toEqual({ ok: true })
    expect(store.values.has(codingAgentTokenSecretName('claude-code'))).toBe(false)
    const pending = handlers.get('coding-agent:sign-in')?.(event, 'claude-code') as Promise<unknown>
    await vi.waitFor(() => expect(setup.signal()).toBeDefined())
    destroyed.emit('destroyed')
    await expect(pending).rejects.toThrow('cancelled')
    expect(setup.signal()?.aborted).toBe(true)
  })
})
