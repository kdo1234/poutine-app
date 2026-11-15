/**
 * Sign-in for the three chat coding agents (Settings → Coding agents;
 * src/domain/codingAgentSignIn.ts has the status shape and the sentences).
 *
 * - Claude Code: Sign in runs the bundled `claude setup-token` on the sandbox
 *   helper's pseudo-terminal (electron/claudeSetupToken.ts), opens the page it
 *   names through main's external-open owner, writes the code the user pastes,
 *   and saves the token it prints in the secret store. A pasted token is saved
 *   the same way. Each run gets it as `CLAUDE_CODE_OAUTH_TOKEN` unless an
 *   environment login is exported.
 * - GitHub Copilot: a GitHub token saved here reaches each run as
 *   `COPILOT_GITHUB_TOKEN` unless one is exported. The status is the SDK's
 *   `getAuthStatus`, so the user's own CLI or gh login still counts.
 * - OpenAI Codex: the user's own CLI login. Sign in, status and Sign out run
 *   the bundled `codex login`, `codex login status` and `codex logout`.
 *
 * The renderer is untrusted (SEC-1): it may save a token or a code, never read
 * one. Status answers carry states, variable names and login names only. No
 * token is logged or put in argv (SEC-4, SEC-7).
 */
import type { CommandResult } from './commandRunner'
import type { SecretStore } from './secretStore'
import { claudeSetupTokenFailure, claudeSetupTokenResult, claudeSignInUrl } from './claudeSetupToken'
import type { NativeQuestion } from './runMcpServerSettings'
import { codexApiKey } from './secretEnv'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import { settleBeforeStop } from '../src/domain/fetchTimeout'
import { markdownTextLines } from '../src/domain/markdownLineEndings'
import { capShownText } from '../src/domain/visibleText'
import { codingAgentLabel, isCodingAgentId, type CodingAgentId } from '../src/domain/codingAgentHarness'
import {
  codingAgentTakesToken,
  isClaudeOAuthToken,
  redactSignInSecrets,
  type CodingAgentSignInStatus,
  type CodingAgentTokenAgent,
} from '../src/domain/codingAgentSignIn'

/** The secret-store name of a token saved for `agent`. */
export function codingAgentTokenSecretName(agent: CodingAgentTokenAgent): string {
  return `codingAgentToken_${agent}`
}

/** Claude Code's environment logins: an exported one wins over the saved token. */
const claudeEnvLogins = [
  'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'AWS_BEARER_TOKEN_BEDROCK',
] as const

/** GitHub Copilot's token variables, in the runtime's order. */
const copilotEnvTokens = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'] as const

function exportedVariable(env: Readonly<Record<string, string>>, names: readonly string[]): string | undefined {
  return names.find((name) => Boolean(env[name]?.trim()))
}

/**
 * A run's environment with the agent's saved token added: Claude Code's as
 * `CLAUDE_CODE_OAUTH_TOKEN` when no environment login is exported, Copilot's
 * as `COPILOT_GITHUB_TOKEN` when that is not exported. Codex is unchanged.
 */
export async function withSavedCodingAgentLogin(
  agent: CodingAgentId,
  env: Record<string, string>,
  store: Pick<SecretStore, 'get'>,
): Promise<Record<string, string>> {
  if (agent === 'claude-code') {
    if (exportedVariable(env, claudeEnvLogins)) return env
    const token = (await store.get(codingAgentTokenSecretName(agent)))?.trim()
    return token ? { ...env, CLAUDE_CODE_OAUTH_TOKEN: token } : env
  }
  if (agent === 'copilot') {
    if (env.COPILOT_GITHUB_TOKEN?.trim()) return env
    const token = (await store.get(codingAgentTokenSecretName(agent)))?.trim()
    return token ? { ...env, COPILOT_GITHUB_TOKEN: token } : env
  }
  return env
}

/** What `codex login status` printed: signed in (with ChatGPT names the account), signed out, or unknown. */
export function codexLoginState(result: CommandResult): Pick<CodingAgentSignInStatus, 'state' | 'account'> {
  const text = `${result.stdout}\n${result.stderr}`
  const loggedIn = /Logged in using ([^\n-]+)/u.exec(text)
  if (result.code === 0 && loggedIn) return /ChatGPT/u.test(loggedIn[1] ?? '') ? { state: 'signed-in', account: 'ChatGPT' } : { state: 'signed-in' }
  if (/Not logged in/u.test(text)) return { state: 'signed-out' }
  return { state: 'unknown' }
}

export type SignInChild = {
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown }
  stdin: { write(text: string): unknown }
  once(event: 'exit', listener: () => void): unknown
}

type CopilotAuth = { isAuthenticated: boolean; login?: string }

export type CodingAgentSignInDeps = {
  store: Pick<SecretStore, 'has' | 'get' | 'set' | 'delete'>
  /** The app's allowlisted environment for one agent (codingAgentEnv), before a saved login is added. */
  agentEnv: (agent: CodingAgentId) => Promise<Record<string, string>>
  /** Starts `claude setup-token` on the helper's pseudo-terminal. Aborting `signal` stops it by its pid. */
  startClaudeSetupToken: (signal: AbortSignal) => Promise<SignInChild>
  /** Runs the bundled Codex CLI as the user's own CLI. */
  runCodex: (args: string[], options: { timeoutMs: number; signal?: AbortSignal }) => Promise<CommandResult>
  /** The SDK's `getAuthStatus` on a Copilot client started with `env`. */
  copilotAuthStatus: (env: Record<string, string>) => Promise<CopilotAuth>
  openBrowser: (url: string) => Promise<void>
  /** Test overrides, in milliseconds. */
  timeouts?: { url?: number; token?: number; status?: number; codexLogin?: number; enterDelay?: number }
}

type ClaudeSession = {
  senderId: number
  controller: AbortController
  child: SignInChild
  output: string
  exited: boolean
  submitting: boolean
  changed: Set<() => void>
}

const outputCap = 256 * 1024
const maxCodeLength = 4096
const maxTokenLength = 8192

/** A status probe's answer, or null when it failed: the row then reads Unknown. */
async function probeOrNull<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work()
  } catch {
    // best-effort: a probe that fails is an unknown sign-in, never a block
    return null
  }
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | null> {
  const deadline = AbortSignal.timeout(ms)
  return settleBeforeStop(work, new Promise((resolve) => { deadline.addEventListener('abort', resolve, { once: true }) }), null)
}

export type CodingAgentSignIn = ReturnType<typeof createCodingAgentSignIn>

export function createCodingAgentSignIn(deps: CodingAgentSignInDeps) {
  const timeouts = {
    url: deps.timeouts?.url ?? 60_000,
    token: deps.timeouts?.token ?? 90_000,
    status: deps.timeouts?.status ?? 20_000,
    codexLogin: deps.timeouts?.codexLogin ?? 600_000,
    enterDelay: deps.timeouts?.enterDelay ?? 300,
  }
  let claude: ClaudeSession | null = null
  let codex: { senderId: number; controller: AbortController } | null = null

  function endClaude(session: ClaudeSession) {
    session.controller.abort()
    if (claude === session) claude = null
  }

  /** Resolves when `found` is true on the session's output, the CLI exits, or the time runs out. */
  function waitFor(session: ClaudeSession, found: () => boolean, ms: number): Promise<'found' | 'exited' | 'timeout'> {
    return new Promise((resolve) => {
      const check = () => {
        if (found()) finish('found')
        else if (session.exited || session.controller.signal.aborted) finish('exited')
      }
      const timer = setTimeout(() => finish('timeout'), ms)
      function finish(outcome: 'found' | 'exited' | 'timeout') {
        clearTimeout(timer)
        session.changed.delete(check)
        resolve(outcome)
      }
      session.changed.add(check)
      check()
    })
  }

  async function startClaude(senderId: number): Promise<{ ok: true; next: 'code' }> {
    if (claude) endClaude(claude)
    const controller = new AbortController()
    const child = await deps.startClaudeSetupToken(controller.signal)
    const session: ClaudeSession = { senderId, controller, child, output: '', exited: false, submitting: false, changed: new Set() }
    const notify = () => { for (const listener of [...session.changed]) listener() }
    child.stdout.on('data', (chunk) => {
      session.output = (session.output + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'))).slice(-outputCap)
      notify()
    })
    child.once('exit', () => {
      session.exited = true
      notify()
    })
    controller.signal.addEventListener('abort', notify, { once: true })
    claude = session
    const outcome = await waitFor(session, () => claudeSignInUrl(session.output) !== null, timeouts.url)
    const url = claudeSignInUrl(session.output)
    if (controller.signal.aborted) throw new Error('Claude Code sign-in was cancelled.')
    if (outcome !== 'found' || !url) {
      endClaude(session)
      throw new Error(outcome === 'timeout' ? 'Claude Code did not show its sign-in page in time.' : 'Claude Code stopped before it showed its sign-in page.')
    }
    await deps.openBrowser(url)
    return { ok: true, next: 'code' }
  }

  async function submitCode(senderId: number, code: unknown): Promise<{ ok: true }> {
    const session = claude
    if (!session || session.senderId !== senderId || session.exited) throw new Error('Choose Sign in to start again.')
    const value = typeof code === 'string' ? code.trim() : ''
    if (!value) throw new Error('Paste the code from the browser.')
    if (value.length > maxCodeLength || [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) throw new Error('This is not the code the browser shows.')
    if (session.submitting) throw new Error('The code is already being checked.')
    session.submitting = true
    session.output = ''
    session.child.stdin.write(value)
    // The CLI reads typed keys: a separate Enter, after the code, submits it.
    await new Promise((resolve) => setTimeout(resolve, timeouts.enterDelay))
    session.child.stdin.write('\r')
    const outcome = await waitFor(session, () => claudeSetupTokenResult(session.output) !== null || claudeSetupTokenFailure(session.output) !== null, timeouts.token)
    const token = claudeSetupTokenResult(session.output)
    const failure = claudeSetupTokenFailure(session.output)
    endClaude(session)
    if (token) {
      await deps.store.set(codingAgentTokenSecretName('claude-code'), token)
      return { ok: true }
    }
    if (failure) throw new Error(`Claude Code did not sign in: ${failure}`)
    throw new Error(outcome === 'timeout' ? 'Claude Code did not answer in time. Choose Sign in to try again.' : 'Claude Code did not return a token. Choose Sign in to try again.')
  }

  async function startCodex(senderId: number): Promise<{ ok: true; next: 'done' }> {
    codex?.controller.abort()
    const controller = new AbortController()
    const mine = { senderId, controller }
    codex = mine
    const result = await deps.runCodex(['login'], { timeoutMs: timeouts.codexLogin, signal: controller.signal })
    if (codex === mine) codex = null
    if (controller.signal.aborted) throw new Error('Codex sign-in was cancelled.')
    if (result.code !== 0) {
      const reason = capShownText(redactSignInSecrets(markdownTextLines(`${result.stderr}\n${result.stdout}`.trim()).pop()?.trim() ?? ''), 240)
      throw new Error(reason ? `Codex did not sign in: ${reason}` : 'Codex did not sign in.')
    }
    return { ok: true, next: 'done' }
  }

  async function claudeStatus(): Promise<CodingAgentSignInStatus> {
    const tokenSaved = await deps.store.has(codingAgentTokenSecretName('claude-code'))
    const variable = exportedVariable(await deps.agentEnv('claude-code'), claudeEnvLogins)
    if (variable) return { agent: 'claude-code', state: 'signed-in', via: 'environment', variable, tokenSaved }
    return tokenSaved ? { agent: 'claude-code', state: 'signed-in', via: 'poutine', tokenSaved } : { agent: 'claude-code', state: 'signed-out', tokenSaved }
  }

  async function copilotStatus(): Promise<CodingAgentSignInStatus> {
    const tokenSaved = await deps.store.has(codingAgentTokenSecretName('copilot'))
    const exported = await deps.agentEnv('copilot')
    const env = await withSavedCodingAgentLogin('copilot', exported, deps.store)
    const auth = await withDeadline(probeOrNull(() => deps.copilotAuthStatus(env)), timeouts.status)
    if (!auth) return { agent: 'copilot', state: 'unknown', tokenSaved }
    if (!auth.isAuthenticated) return { agent: 'copilot', state: 'signed-out', tokenSaved }
    const variable = exported.COPILOT_GITHUB_TOKEN?.trim() ? 'COPILOT_GITHUB_TOKEN' : tokenSaved ? undefined : exportedVariable(exported, copilotEnvTokens)
    const via = variable ? 'environment' : tokenSaved ? 'poutine' : 'cli'
    return { agent: 'copilot', state: 'signed-in', via, tokenSaved, ...(variable ? { variable } : {}), ...(auth.login ? { account: auth.login } : {}) }
  }

  async function codexStatus(): Promise<CodingAgentSignInStatus> {
    const env = await deps.agentEnv('codex')
    if (codexApiKey(env)) return { agent: 'codex', state: 'signed-in', via: 'environment', variable: env.OPENAI_API_KEY ? 'OPENAI_API_KEY' : 'CODEX_API_KEY', tokenSaved: false }
    const result = await probeOrNull(() => deps.runCodex(['login', 'status'], { timeoutMs: timeouts.status }))
    const state = result ? codexLoginState(result) : { state: 'unknown' as const }
    return { agent: 'codex', ...state, ...(state.state === 'signed-in' ? { via: 'cli' as const } : {}), tokenSaved: false }
  }

  async function statusOf(agent: CodingAgentId): Promise<CodingAgentSignInStatus> {
    if (agent === 'claude-code') return claudeStatus()
    if (agent === 'copilot') return copilotStatus()
    return codexStatus()
  }

  return {
    status: (): Promise<CodingAgentSignInStatus[]> => Promise.all([claudeStatus(), copilotStatus(), codexStatus()]),
    statusOf,
    /**
     * A run's readiness probe: false only when this agent is known to be signed out (Claude Code
     * with no saved token and no environment login; Codex whose CLI says so). Copilot's drive asks
     * the SDK itself, so it is unknown here. Unknown never blocks a run.
     */
    async signedIn(agent: CodingAgentId): Promise<boolean | null> {
      if (agent === 'copilot') return null
      const status = await statusOf(agent)
      return status.state === 'signed-out' ? false : null
    },
    runEnv: (agent: CodingAgentId, env: Record<string, string>) => withSavedCodingAgentLogin(agent, env, deps.store),
    signIn(senderId: number, agent: unknown): Promise<{ ok: true; next: 'code' | 'done' }> {
      if (agent === 'claude-code') return startClaude(senderId)
      if (agent === 'codex') return startCodex(senderId)
      if (agent === 'copilot') return Promise.reject(new Error('GitHub Copilot signs in with a GitHub token or your own Copilot CLI login.'))
      return Promise.reject(new Error('Unknown coding agent.'))
    },
    submitCode,
    /** Stops this window's sign-in: the CLI is stopped by its pid. */
    cancel(senderId: number): { ok: true } {
      if (claude?.senderId === senderId) endClaude(claude)
      if (codex?.senderId === senderId) {
        codex.controller.abort()
        codex = null
      }
      return { ok: true }
    },
    async saveToken(agent: unknown, token: unknown): Promise<{ ok: true }> {
      if (typeof agent !== 'string' || !isCodingAgentId(agent) || !codingAgentTakesToken(agent)) throw new Error('This coding agent does not take a token.')
      const value = typeof token === 'string' ? token.trim() : ''
      if (!value) throw new Error('The token is empty.')
      if (value.length > maxTokenLength) throw new Error('The token is too long.')
      if (agent === 'claude-code' && !isClaudeOAuthToken(value)) throw new Error('This is not a long-lived Claude Code token. One starts with sk-ant-oat01-.')
      if (agent === 'copilot' && !/^[A-Za-z0-9_]{20,}$/u.test(value)) throw new Error('This is not a GitHub token.')
      await deps.store.set(codingAgentTokenSecretName(agent), value)
      return { ok: true }
    },
    async signOut(agent: unknown): Promise<{ ok: true }> {
      if (typeof agent !== 'string' || !isCodingAgentId(agent)) throw new Error('Unknown coding agent.')
      if (codingAgentTakesToken(agent)) {
        await deps.store.delete(codingAgentTokenSecretName(agent))
        return { ok: true }
      }
      const result = await deps.runCodex(['logout'], { timeoutMs: timeouts.status })
      if (result.code !== 0 && !/Not logged in/u.test(`${result.stdout}\n${result.stderr}`)) throw new Error(`${codingAgentLabel(agent)} did not sign out.`)
      return { ok: true }
    },
  }
}

export const codingAgentSignInIpcChannels = [
  'coding-agent:sign-in-status',
  'coding-agent:sign-in',
  'coding-agent:sign-in-code',
  'coding-agent:cancel-sign-in',
  'coding-agent:save-sign-in-token',
  'coding-agent:sign-out',
] as const

/** The native question before Sign out: Codex's also signs the user's own CLI out everywhere. */
function codingAgentSignOutQuestion(agent: CodingAgentId): NativeQuestion {
  switch (agent) {
    case 'claude-code':
      return { message: 'Sign Claude Code out?', detail: 'Poutine deletes the Claude Code token it saved. Chat cannot run Claude Code until you sign in again.', confirmLabel: 'Sign Out' }
    case 'copilot':
      return { message: 'Remove the saved GitHub token?', detail: 'GitHub Copilot runs then use your own Copilot CLI or gh login, if you have one.', confirmLabel: 'Remove' }
    case 'codex':
      return { message: 'Sign out of Codex?', detail: 'This signs your own Codex CLI out too, in Terminal and in every other app that uses it.', confirmLabel: 'Sign Out' }
  }
}

/**
 * Saving a token over a saved token or an existing login (an exported variable, the CLI's own login)
 * replaces the account later runs use. Main cannot tell a typed save from a renderer-planted one, so it asks.
 */
function codingAgentReplaceTokenQuestion(agent: CodingAgentId): NativeQuestion {
  return { message: `Replace the ${codingAgentLabel(agent)} sign-in?`, detail: `Poutine will use the token you entered instead of the ${codingAgentLabel(agent)} login it has now. Only continue if you just entered this token in Settings.`, confirmLabel: 'Replace' }
}

type SignInSender = { id: number; once(event: 'destroyed', listener: () => void): unknown }
type SignInEvent = { sender: SignInSender }
type IpcLike = Pick<IpcRegistrar<SignInEvent>, 'handle'>

/** The sign-in channels. None returns a token: status answers are states and names only. Sign out and replacing a saved login ask first. */
export function registerCodingAgentSignInIpc(ipc: IpcLike, signIn: CodingAgentSignIn, confirm: (sender: SignInSender, question: NativeQuestion) => Promise<boolean>): void {
  const watched = new Set<number>()
  const watch = (sender: SignInEvent['sender']) => {
    if (watched.has(sender.id)) return
    watched.add(sender.id)
    sender.once('destroyed', () => {
      watched.delete(sender.id)
      signIn.cancel(sender.id)
    })
  }
  ipc.handle('coding-agent:sign-in-status', () => signIn.status())
  ipc.handle('coding-agent:sign-in', (event, agent) => {
    watch(event.sender)
    return signIn.signIn(event.sender.id, agent)
  })
  ipc.handle('coding-agent:sign-in-code', (event, code) => signIn.submitCode(event.sender.id, code))
  ipc.handle('coding-agent:cancel-sign-in', (event) => signIn.cancel(event.sender.id))
  ipc.handle('coding-agent:save-sign-in-token', async (event, agent, token) => {
    if (typeof agent !== 'string' || !isCodingAgentId(agent) || !codingAgentTakesToken(agent)) throw new Error('This coding agent does not take a token.')
    const current = (await signIn.status()).find((status) => status.agent === agent)
    const replaces = !current || current.tokenSaved || current.state !== 'signed-out'
    if (replaces && !(await confirm(event.sender, codingAgentReplaceTokenQuestion(agent)))) return { ok: false as const, reason: 'declined' as const }
    return signIn.saveToken(agent, token)
  })
  ipc.handle('coding-agent:sign-out', async (event, agent) => {
    if (typeof agent !== 'string' || !isCodingAgentId(agent)) throw new Error('Unknown coding agent.')
    if (!(await confirm(event.sender, codingAgentSignOutQuestion(agent)))) return { ok: false as const, reason: 'declined' as const }
    return signIn.signOut(agent)
  })
}
