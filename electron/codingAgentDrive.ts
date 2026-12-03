/**
 * Drives one Claude Code, GitHub Copilot, or OpenAI Codex turn through the
 * official SDK. Tests pass `ports` so they never load the native binaries.
 * Production imports the pinned packages here:
 * @anthropic-ai/claude-agent-sdk, @github/copilot-sdk, @openai/codex-sdk.
 *
 * The prompt is the SDK input. Spawn hooks reject it if it lands in argv.
 * Claude's bundled process is wrapped by the caller (the macOS Seatbelt
 * profile). Copilot and Codex are not wrapped: they run as the user's own
 * CLIs, with their own home, login, history and telemetry settings,
 * and get exactly the "MCP servers for Poutine runs" list
 * (electron/runMcpServerList.ts, SEC-10). No agent resumes a session: every
 * turn carries the whole conversation.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ChildProcess } from 'node:child_process'
import { killNow, processSupervisor, spawnSupervised } from './processSupervisor'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { SpawnedProcess, Options } from '@anthropic-ai/claude-agent-sdk'
import type { SessionEvent } from '@github/copilot-sdk'
import type { ThreadEvent } from '@openai/codex-sdk'
import { assertCredentialsNotInArgv, codexMcpTokenEnvVar, codexRunEnv } from './secretEnv'
import { claudeCodeExecutablePath, codexCliExecutablePath, copilotRuntimePath } from './codingAgentBinaries'
import {
  assertOnlyRunServers,
  codexRunServerOverrides,
  codexSwitchOffOverrides,
  copilotSwitchOffNames,
  listCodexMcpServers,
  listCopilotMcpServerNames,
  listCopilotSessionServers,
  type CopilotMcpListingClient,
} from './runMcpServerList'
import { withTelemetryOff } from './telemetryOffEnv'
import type { RunMcpServer } from '../src/domain/runMcpServers'
import { codingAgentChatToolNames } from '../src/domain/codingAgentToolCatalog'
import {
  claudeSandboxMessage,
  codingAgentLabel,
  codingAgentSandboxRefusal,
  type CodingAgentHost,
  codingAgentSignedOutMessage,
} from '../src/domain/codingAgentHarness'
import {
  assertPromptNotInArgv,
  claudeQueryOptions,
  codexLaunchConfig,
  codexFeatureOverrides,
  codexProjectTrustOverride,
  copilotClientOptions,
  copilotSessionConfig,
  type CodingAgentProvider,
} from './codingAgentPolicy'
import { asError, followAbort, withTimeout } from '../src/domain/errors'
import type { CodingAgentRunChoice } from '../src/domain/codingAgentModels'
import { settleBeforeStop } from '../src/domain/fetchTimeout'

export const COPILOT_TURN_TIMEOUT_MS = 1_800_000
const CODEX_TURN_TIMEOUT_MS = COPILOT_TURN_TIMEOUT_MS
const CODEX_ABORT_GRACE_MS = 2_000

export type CodingAgentSandbox = {
  /** `mcpUrl` is the run's loopback MCP server; the sandbox lets the CLI reach that port and no other but the proxy's. */
  wrap: (binary: string, args: string[], cwd: string, env: Record<string, string>, mcpUrl: string) => {
    command: string
    args: string[]
    cwd: string
    env: Record<string, string>
  }
  close: () => void
}

type CodingAgentSpawn = (
  command: string,
  args: string[],
  options: { cwd?: string; env: Record<string, string>; signal?: AbortSignal },
) => SpawnedProcess

export type CodingAgentDriveInput = {
  provider: CodingAgentProvider
  prompt: string
  /** The checked model and thinking level ('' each is the agent's default; src/domain/codingAgentModels.ts). */
  runChoice?: CodingAgentRunChoice
  cwd: string
  env: Record<string, string>
  mcpUrl: string
  mcpToken: string
  signal: AbortSignal
  onLine: (line: string) => void
  /** Mac requires Claude Code's Seatbelt handle. Windows spawns the CLI directly. */
  host?: CodingAgentHost
  claudeSandbox?: CodingAgentSandbox
  spawn?: CodingAgentSpawn
  /** "MCP servers for Poutine runs" from app settings: every run gets exactly these, each at Poutine's MCP server. */
  mcpServers?: readonly RunMcpServer[]
  /** Test override. Production uses `CODEX_TURN_TIMEOUT_MS`. */
  codexTurnTimeoutMs?: number
  /** Test override for how long a Codex abort may take before the CLI is killed. */
  codexAbortGraceMs?: number
  /** Renderer approval for a write whose arguments this process can see. */
  approveWrite?: (name: string, args: Record<string, unknown>) => Promise<string | null>
  /** When true, `query_browser_history` is on the allowlist. Consent off omits it. */
  includeBrowserHistory?: boolean
}

export type CodingAgentSdkPorts = {
  claudeQuery?: typeof import('@anthropic-ai/claude-agent-sdk').query
  copilotClient?: typeof import('@github/copilot-sdk').CopilotClient
  codex?: typeof import('@openai/codex-sdk').Codex
  /** Test override for `codex mcp list --json`. Production runs the pinned CLI. */
  listCodexMcpServers?: typeof listCodexMcpServers
  /** Test override for the Codex CLI a run spawns and records. Production spawns the pinned CLI in node_modules. */
  codexPath?: string
}

const codingAgentDrives: Record<CodingAgentProvider, (input: CodingAgentDriveInput, ports?: CodingAgentSdkPorts) => Promise<void>> = {
  'claude-code': driveClaude,
  copilot: driveCopilot,
  codex: driveCodex,
}

export async function driveCodingAgent(input: CodingAgentDriveInput, ports?: CodingAgentSdkPorts): Promise<void> {
  if (input.signal.aborted) return
  const sandboxReason = codingAgentSandboxRefusal(input.provider, Boolean(input.claudeSandbox), input.host ?? 'mac')
  if (sandboxReason) throw new Error(sandboxReason)
  return codingAgentDrives[input.provider](input, ports)
}

async function driveClaude(input: CodingAgentDriveInput, ports?: CodingAgentSdkPorts): Promise<void> {
  const sandboxReason = codingAgentSandboxRefusal('claude-code', Boolean(input.claudeSandbox), input.host ?? 'mac')
  if (sandboxReason) throw new Error(sandboxReason)
  const query = ports?.claudeQuery ?? (await import('@anthropic-ai/claude-agent-sdk')).query
  const abortController = new AbortController()
  const spawnProcess = claudeSpawn(input)
  let active: { close(): void } | undefined
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    active?.close()
  }
  const onAbort = () => {
    if (!abortController.signal.aborted) abortController.abort()
    close()
  }
  const followed = followAbort(input.signal, onAbort)
  try {
    if (input.signal.aborted) return
    const stream = query({
      prompt: input.prompt,
      options: {
        ...claudeQueryOptions({ ...input, runChoice: input.runChoice, servers: runServers(input, codingAgentLabel('claude-code')), claudeCodePath: claudeCodeExecutablePath() }),
        abortController,
        spawnClaudeCodeProcess: spawnProcess,
      },
    })
    active = stream
    for await (const message of stream) {
      input.onLine(JSON.stringify(message))
    }
  } catch (error) {
    if (input.signal.aborted || abortController.signal.aborted) return
    throw error
  } finally {
    followed.stop()
    close()
  }
}

function claudeSpawn(input: CodingAgentDriveInput): NonNullable<Options['spawnClaudeCodeProcess']> {
  const start = input.spawn ?? defaultSpawn
  const sandbox = input.claudeSandbox
  return (options) => {
    if (!sandbox) {
      if ((input.host ?? 'mac') === 'mac') throw new Error(claudeSandboxMessage)
      assertPromptNotInArgv(options.args, input.prompt)
      assertCredentialsNotInArgv(options.args, [input.mcpToken])
      return start(options.command, options.args, { cwd: options.cwd ?? input.cwd, env: stringEnv(options.env), signal: options.signal })
    }
    assertPromptNotInArgv(options.args, input.prompt)
    const wrapped = sandbox.wrap(options.command, options.args, options.cwd ?? input.cwd, stringEnv(options.env), input.mcpUrl)
    assertPromptNotInArgv(wrapped.args, input.prompt)
    assertCredentialsNotInArgv(wrapped.args, [input.mcpToken])
    return start(wrapped.command, wrapped.args, { cwd: wrapped.cwd, env: withTelemetryOff(wrapped.env), signal: options.signal })
  }
}

function defaultSpawn(command: string, args: string[], options: { cwd?: string; env: Record<string, string>; signal?: AbortSignal }): SpawnedProcess {
  return spawnSupervised('coding-agent', command, args, {
    cwd: options.cwd,
    env: withTelemetryOff(options.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    signal: options.signal,
  })
}

/** The run's server list; a run refuses to start without one. */
function runServers(input: CodingAgentDriveInput, label: string): readonly RunMcpServer[] {
  if (!input.mcpServers) throw new Error(`${label} needs MCP servers for Poutine runs, so the run was refused.`)
  return input.mcpServers
}

async function driveCopilot(input: CodingAgentDriveInput, ports?: CodingAgentSdkPorts): Promise<void> {
  // The SDK spawns the CLI itself. The hook starts it as the leader of its own process group and
  // records its pid, so a group kill reaches its grandchildren, also after a crash.
  const runtimePath = copilotRuntimePath()
  const watched = createCodexProcessSet(runtimePath, 'coding-agent')
  const release = installCodexSpawnHook()
  try {
    await withCodexProcessSet(watched, () => driveCopilotRun(input, ports, runtimePath))
  } finally {
    forgetCodexProcessSet(watched)
    release()
  }
}

/**
 * The Copilot login a run would use: `getAuthStatus` on a client started like a run's, with
 * `env` (a saved token is already in it), then stopped. Settings → Coding agents shows it.
 */
export async function copilotAuthStatus(env: Record<string, string>, cwd: string, ports?: CodingAgentSdkPorts): Promise<{ isAuthenticated: boolean; login?: string }> {
  const runtimePath = copilotRuntimePath()
  const watched = createCodexProcessSet(runtimePath, 'coding-agent')
  const release = installCodexSpawnHook()
  try {
    return await withCodexProcessSet(watched, async () => {
      const Client = ports?.copilotClient ?? (await import('@github/copilot-sdk')).CopilotClient
      const client = new Client(copilotClientOptions({ cwd, env, runtimePath }))
      try {
        await client.start()
        const status = await client.getAuthStatus()
        return { isAuthenticated: status.isAuthenticated === true, ...(status.login ? { login: status.login } : {}) }
      } finally {
        await shutdownCopilot(client, false)
      }
    })
  } finally {
    forgetCodexProcessSet(watched)
    release()
  }
}

async function driveCopilotRun(input: CodingAgentDriveInput, ports: CodingAgentSdkPorts | undefined, runtimePath: string): Promise<void> {
  const label = codingAgentLabel('copilot')
  const servers = runServers(input, label)
  const Client = ports?.copilotClient ?? (await import('@github/copilot-sdk')).CopilotClient
  const client = new Client(copilotClientOptions({ cwd: input.cwd, env: input.env, runtimePath }))
  let session: Awaited<ReturnType<typeof client.createSession>> | undefined
  let turnError: unknown
  try {
    await client.start()
    const withAuth = client as { getAuthStatus?: () => Promise<{ isAuthenticated?: boolean }> }
    if (typeof withAuth.getAuthStatus === 'function') {
      const status = await withAuth.getAuthStatus()
      if (status?.isAuthenticated === false) throw new Error(codingAgentSignedOutMessage('copilot'))
    }
    const listed = await listCopilotMcpServerNames(client as unknown as CopilotMcpListingClient)
    const config = copilotSessionConfig({
      cwd: input.cwd,
      mcpUrl: input.mcpUrl,
      mcpToken: input.mcpToken,
      servers,
      disabledMcpServers: copilotSwitchOffNames(listed, servers),
      approveWrite: input.approveWrite,
      includeBrowserHistory: input.includeBrowserHistory,
      runChoice: input.runChoice,
    })
    session = await client.createSession(config)
    // A plugin's server, or one added between the listing and the session, stops the run before the prompt goes out.
    assertOnlyRunServers(label, await listCopilotSessionServers(session), servers, input.mcpUrl)
    const sessionId = session.sessionId
    // The start-up line names the chosen model, which the reply footer credits (the account default has no name here).
    emit(input, { type: 'system', subtype: 'init', session_id: sessionId, ...(input.runChoice?.model ? { model: input.runChoice.model } : {}) })
    let streamed = false
    let sawError = false
    const unsubscribe = session.on((event: SessionEvent) => {
      if (event.type === 'assistant.message_delta') {
        if (!event.data.deltaContent) return
        streamed = true
        emit(input, textDelta(sessionId, event.data.deltaContent))
        return
      }
      if (event.type === 'assistant.message') {
        if (streamed || !event.data.content) return
        streamed = true
        emit(input, textDelta(sessionId, event.data.content))
        return
      }
      if (event.type === 'tool.execution_start') {
        emit(input, toolUse(sessionId, event.data.toolName, objectInput(event.data.arguments)))
        return
      }
      if (event.type === 'session.error') {
        sawError = true
        emit(input, resultError(sessionId, event.data.message))
      }
    })
    let resolveAbort: (value: { status: 'abort' }) => void = () => undefined
    const aborted = new Promise<{ status: 'abort' }>((resolve) => { resolveAbort = resolve })
    const abortSession = () => {
      void session?.abort()
      resolveAbort({ status: 'abort' })
    }
    const followed = followAbort(input.signal, abortSession)
    try {
      // A rejection of the losing sendAndWait is caught here, including when abort wins the race.
      const send = (async () => {
        try {
          await session.sendAndWait(input.prompt, COPILOT_TURN_TIMEOUT_MS)
          return { status: 'done' as const }
        } catch (error: unknown) {
          return { status: 'error' as const, error }
        }
      })()
      const outcome = await settleBeforeStop(send, aborted, { status: 'abort' as const })
      if (outcome.status === 'error' && !input.signal.aborted) {
        if (!sawError) emit(input, resultError(sessionId, outcome.error instanceof Error ? outcome.error.message : `${label} failed.`))
        turnError = outcome.error
      } else if (outcome.status === 'done' && !sawError && !input.signal.aborted) {
        emit(input, resultOk(sessionId))
      }
    } finally {
      followed.stop()
      unsubscribe()
    }
  } catch (error) {
    turnError = error
  } finally {
    // The session stays in the user's Copilot history, like a session the CLI ran itself.
    // best-effort: disconnecting a session that has already ended
    await session?.disconnect().catch(() => undefined)
    const killed = await shutdownCopilot(client, input.signal.aborted)
    if (killed && !input.signal.aborted) {
      turnError ??= new Error(`${label} did not exit and was stopped.`)
    }
  }
  if (turnError) throw asError(turnError)
}

type CopilotChild = {
  pid?: number
  exitCode: number | null
  signalCode: NodeJS.Signals | null
}

type CopilotShutdownClient = {
  stop: () => Promise<unknown>
  forceStop?: () => Promise<void>
  cliProcess?: CopilotChild | null
}

/** `stop` SIGTERMs and then drops `cliProcess` even when the child is still alive.
 *  The child is captured first. Abort skips that wait and SIGKILLs. A normal
 *  stop that leaves the child alive is followed by `forceStop` and SIGKILL. */
export async function shutdownCopilot(sdkClient: object, force: boolean): Promise<boolean> {
  // The SDK keeps `cliProcess` off its public type; the shutdown reads it from the client it started.
  const client = sdkClient as CopilotShutdownClient
  const child = client.cliProcess ?? null
  const alive = () => child != null && child.exitCode == null && child.signalCode == null
  if (force) {
    const hadToKill = alive()
    // best-effort: stopping a client that has already exited
    await client.forceStop?.().catch(() => undefined)
    if (alive()) {
      if (child?.pid != null) killNow(child.pid)
    }
    return hadToKill
  }
  // best-effort: stopping a client that has already exited
  await client.stop().catch(() => undefined)
  if (!alive()) return false
  // best-effort: stopping a client that has already exited
  await client.forceStop?.().catch(() => undefined)
  if (alive()) {
    if (child?.pid != null) killNow(child.pid)
  }
  return true
}

async function driveCodex(input: CodingAgentDriveInput, ports?: CodingAgentSdkPorts): Promise<void> {
  const label = codingAgentLabel('codex')
  const servers = runServers(input, label)
  const watched = createCodexProcessSet(ports?.codexPath)
  const listServers = ports?.listCodexMcpServers ?? listCodexMcpServers
  let runError: unknown
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  let releaseSpawn: () => void = () => undefined
  let stopFollow = () => {}
  try {
    // ThreadOptions has no elicitation callback that sees tool arguments.
    // MCP tools/call shows the one approval dialog. approvalPolicy stays never.
    // The hook stays installed for an injected client too, so a test can spawn
    // the pinned CLI and have this run's set record it.
    releaseSpawn = installCodexSpawnHook()
    await withCodexProcessSet(watched, async () => {
      const CodexClient = ports?.codex ?? (await import('@openai/codex-sdk')).Codex
      const codexPath = ports?.codexPath ?? codexCliExecutablePath()
      const listing = { codexPath, cwd: input.cwd, env: codexRunEnv(input.env, input.mcpToken) }
      const added = codexRunServerOverrides(servers, {
        url: input.mcpUrl,
        bearerTokenEnvVar: codexMcpTokenEnvVar,
        tools: codingAgentChatToolNames(input),
      })
      const trust = [codexProjectTrustOverride(input.cwd), ...codexFeatureOverrides()]
      const listed = await listServers({ ...listing, overrides: [...trust, ...added] })
      const mcpOverrides = [...added, ...codexSwitchOffOverrides(listed, servers)]
      const launch = codexLaunchConfig({ cwd: input.cwd, env: input.env, mcpToken: input.mcpToken, mcpOverrides, codexPath, runChoice: input.runChoice })
      const client = new CodexClient(launch.options)
      const deadline = new AbortController()
      const timeoutMs = input.codexTurnTimeoutMs ?? CODEX_TURN_TIMEOUT_MS
      const graceMs = input.codexAbortGraceMs ?? CODEX_ABORT_GRACE_MS
      // The SDK sees `deadline` only. Stopping the follow on a finished turn leaves that
      // signal alone, so the time limit cannot abort a turn that already ended.
      const signal = deadline.signal
      let endGrace: () => void = () => undefined
      const timedOut = new Promise<void>((resolve) => { endGrace = resolve })
      const stopRun = () => {
        if (!deadline.signal.aborted) deadline.abort()
        if (!graceTimer) graceTimer = setTimeout(endGrace, graceMs)
      }
      const followed = followAbort(withTimeout(input.signal, timeoutMs), stopRun)
      stopFollow = followed.stop
      const thread = client.startThread(launch.thread)
      const streamed = await thread.runStreamed(input.prompt, { signal })
      // Once the run started, the same listing with the run's overrides must show only the run's servers:
      // a server added between the listing and the run stops it.
      let extraServers: unknown
      const checked = (async () => {
        try {
          const running = await listServers({ ...listing, overrides: [...trust, ...mcpOverrides] })
          return assertOnlyRunServers(label, running, servers, input.mcpUrl)
        } catch (error: unknown) {
          extraServers = error
          stopRun()
        }
      })()
      try {
        await readCodexEvents(input, streamed.events, signal, timedOut, watched)
      } catch (error) {
        await checked
        throw extraServers ?? error
      }
      await checked
      if (extraServers) throw asError(extraServers)
    })
  } catch (error) {
    runError = error
  } finally {
    stopFollow()
    if (graceTimer) clearTimeout(graceTimer)
    releaseSpawn()
    forgetCodexProcessSet(watched)
  }
  if (runError) throw asError(runError)
}

async function readCodexEvents(
  input: CodingAgentDriveInput,
  events: AsyncIterable<ThreadEvent>,
  signal: AbortSignal,
  timedOut: Promise<void>,
  watched: CodexProcessSet,
): Promise<void> {
  const iterator = events[Symbol.asyncIterator]()
  const seenText = new Map<string, string>()
  const seenTools = new Set<string>()
  let sessionId = ''
  let nextSettled = true
  try {
    while (true) {
      nextSettled = false
      const pending = (async () => {
        try {
          const value = await iterator.next()
          return { kind: 'next' as const, value }
        } catch (error: unknown) {
          return { kind: 'error' as const, error }
        }
      })()
      const winner = await settleBeforeStop(pending, timedOut, { kind: 'timeout' as const })
      nextSettled = winner.kind !== 'timeout'
      if (winner.kind === 'timeout') {
        finishAbortedCodex(input, watched)
        return
      }
      if (winner.kind === 'error') {
        if (!signal.aborted) throw winner.error
        await timedOut
        finishAbortedCodex(input, watched)
        return
      }
      if (winner.value.done) {
        if (signal.aborted) killCodexProcessSet(watched)
        return
      }
      const next = mapCodexEvent(winner.value.value, { sessionId, seenText, seenTools, model: input.runChoice?.model })
      if (next.sessionId) sessionId = next.sessionId
      for (const line of next.lines) emit(input, line)
      // An event during the grace window is not a clean exit. Wait out the
      // grace, then SIGKILL. Forget runs only after this returns.
      if (signal.aborted) {
        await timedOut
        finishAbortedCodex(input, watched)
        return
      }
    }
  } finally {
    // return() waits for an in-flight next(). A turn that ignores abort never
    // settles that next(), so closing it here would hang the drive.
    // best-effort: closing an iterator that has already ended
    if (nextSettled) await iterator.return?.(undefined).catch(() => undefined)
  }
}

function finishAbortedCodex(input: CodingAgentDriveInput, watched: CodexProcessSet): void {
  killCodexProcessSet(watched)
  if (!input.signal.aborted) throw new Error('OpenAI Codex timed out.')
}

export type CodexProcessSet = {
  readonly pids: Set<number>
  /** The CLI whose children this set records. Unset means the pinned Codex CLI. */
  readonly executable?: string
  /** The kind the supervisor records its pids under. Unset means `codex`. */
  readonly kind?: 'codex' | 'coding-agent'
}

const codexSpawnStore = new AsyncLocalStorage<CodexProcessSet>()
let codexSpawnHooks = 0
type CodexChildSpawn = (this: ChildProcess, options: { file?: string; detached?: boolean }) => unknown
let codexSpawnOriginal: CodexChildSpawn | undefined

function codexSpawnMethod(): { spawn: CodexChildSpawn } {
  const childProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
  return childProcess.ChildProcess.prototype as unknown as { spawn: CodexChildSpawn }
}

function isCodexExecutableOf(set: CodexProcessSet, file: string): boolean {
  try {
    return realpathSync(file) === realpathSync(set.executable ?? codexCliExecutablePath())
  } catch {
    // best-effort: an executable path that cannot be resolved is not this process
    return false
  }
}

const liveCodexProcessSets = new Set<CodexProcessSet>()

export function createCodexProcessSet(executable?: string, kind?: 'coding-agent'): CodexProcessSet {
  const set: CodexProcessSet = { pids: new Set(), ...(executable ? { executable } : {}), ...(kind ? { kind } : {}) }
  liveCodexProcessSets.add(set)
  return set
}

/** SIGKILL every Codex pid still recorded. Quit calls this before `app.exit`, which does not wait for the abort grace timer. */
export function killEveryRecordedCodexProcess(): void {
  for (const set of liveCodexProcessSets) killCodexProcessSet(set)
}

/** Records a Codex child started for this run. */
export function noteCodexChild(set: CodexProcessSet, pid: number): void {
  if (pid <= 0) return
  set.pids.add(pid)
  processSupervisor.note(set.kind ?? 'codex', pid)
}

/** Signals only this run's process groups, then forgets them. */
export function killCodexProcessSet(set: CodexProcessSet): void {
  for (const pid of set.pids) {
    killNow(pid)
    processSupervisor.forget(pid)
  }
  set.pids.clear()
}

/** Drops this run's pids without signalling them. */
export function forgetCodexProcessSet(set: CodexProcessSet): void {
  for (const pid of set.pids) processSupervisor.forget(pid)
  set.pids.clear()
  liveCodexProcessSets.delete(set)
}

export function withCodexProcessSet<T>(set: CodexProcessSet, body: () => T): T {
  return codexSpawnStore.run(set, body)
}

/**
 * Reference-counted. The SDK binds `spawn` when its module loads, so replacing
 * the CommonJS export never sees that call. `ChildProcess.prototype.spawn` is
 * what that binding still invokes. The original method returns when the last
 * run releases the hook. Only a child whose file is the set's Codex CLI (the pinned one
 * unless a test injected a stand-in) is noted.
 */
export function installCodexSpawnHook(): () => void {
  const proto = codexSpawnMethod()
  if (codexSpawnHooks === 0) {
    const original = proto.spawn
    codexSpawnOriginal = original
    proto.spawn = function (this: ChildProcess, options: { file?: string; detached?: boolean }) {
      const owner = codexSpawnStore.getStore()
      const file = typeof options?.file === 'string' ? options.file : ''
      const ours = owner !== undefined && file !== '' && isCodexExecutableOf(owner, file)
      // The SDKs spawn without `detached`, so the child would share this app's group and the
      // supervisor's group kill would signal the wrong group. A leader's kill reaches its grandchildren.
      if (ours) options.detached = true
      const result = original.call(this, options)
      if (ours && typeof this.pid === 'number') noteCodexChild(owner, this.pid)
      return result
    }
  }
  codexSpawnHooks += 1
  let released = false
  return () => {
    if (released) return
    released = true
    codexSpawnHooks -= 1
    if (codexSpawnHooks === 0 && codexSpawnOriginal) {
      proto.spawn = codexSpawnOriginal
      codexSpawnOriginal = undefined
    }
  }
}

function mapCodexEvent(
  event: ThreadEvent,
  state: { sessionId: string; seenText: Map<string, string>; seenTools: Set<string>; model?: string },
): { sessionId?: string; failed?: boolean; lines: Record<string, unknown>[] } {
  if (event.type === 'thread.started') {
    return { sessionId: event.thread_id, lines: [{ type: 'system', subtype: 'init', session_id: event.thread_id, ...(state.model ? { model: state.model } : {}) }] }
  }
  if (event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed') {
    const item = event.item
    if (item.type === 'agent_message') {
      const previous = state.seenText.get(item.id) ?? ''
      const delta = item.text.startsWith(previous) ? item.text.slice(previous.length) : item.text
      state.seenText.set(item.id, item.text.startsWith(previous) ? item.text : previous + item.text)
      return { lines: delta ? [textDelta(state.sessionId, delta)] : [] }
    }
    if ((item.type === 'mcp_tool_call' || item.type === 'command_execution') && !state.seenTools.has(item.id)) {
      state.seenTools.add(item.id)
      if (item.type === 'command_execution') {
        return { lines: [toolUse(state.sessionId, 'command', { command: item.command })] }
      }
      return { lines: [toolUse(state.sessionId, item.tool, objectInput(item.arguments))] }
    }
    return { lines: [] }
  }
  if (event.type === 'turn.completed') {
    return {
      lines: [resultOk(state.sessionId, {
        input_tokens: event.usage.input_tokens,
        output_tokens: event.usage.output_tokens,
        cache_read_input_tokens: event.usage.cached_input_tokens,
      })],
    }
  }
  if (event.type === 'turn.failed') return { failed: true, lines: [resultError(state.sessionId, event.error.message)] }
  if (event.type === 'error') return { failed: true, lines: [resultError(state.sessionId, event.message)] }
  return { lines: [] }
}

function emit(input: CodingAgentDriveInput, value: Record<string, unknown>) {
  input.onLine(JSON.stringify(value))
}

function textDelta(sessionId: string, text: string) {
  return { type: 'stream_event', session_id: sessionId, event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }
}

function toolUse(sessionId: string, name: string, input: Record<string, unknown>) {
  return { type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', name, input }] } }
}

function resultOk(sessionId: string, usage?: Record<string, number>) {
  return { type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: '', ...(usage ? { usage } : {}) }
}

function resultError(sessionId: string, message: string) {
  return { type: 'result', subtype: 'error', is_error: true, session_id: sessionId, result: message }
}

function objectInput(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : value === undefined ? {} : { value }
}

function stringEnv(env: { [key: string]: string | undefined }): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value
  return out
}
