/**
 * SDK options for Claude Code, GitHub Copilot, and OpenAI Codex.
 * Versions checked: @anthropic-ai/claude-agent-sdk 0.3.306,
 * @github/copilot-sdk 1.0.24, @openai/codex-sdk 0.163.0.
 *
 * Vault contents are synced and untrusted. None of these options grant
 * bypassPermissions, approve-all, workspace-write, or danger-full-access.
 * The prompt is a protocol field. It is not placed in argv.
 */
import type { Options, PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import type { CopilotClientOptions, PermissionRequest, PermissionRequestResult, SessionConfig } from '@github/copilot-sdk'
import type { CodexOptions, ThreadOptions } from '@openai/codex-sdk'
import { chatToolByName } from '../src/domain/chatToolDefinitions'
import { slashPath } from '../src/domain/vaultPathIdentity'
import { codingAgentChatToolNames } from '../src/domain/codingAgentToolCatalog'
import type { CodingAgentRunChoice } from '../src/domain/codingAgentModels'
import { codingAgentToolCallTimeoutMs } from '../src/domain/chatToolApproval'
import { defaultRunMcpServers, poutineRunMcpServerName, type RunMcpServer } from '../src/domain/runMcpServers'
import { codingAgentDisallowedTools, userCodingAgentCliEnv } from './codingAgentEnv'
import { addedMcpServerUrl } from './codingAgentMcp'
import { assertCredentialsNotInArgv, codexApiKey, codexRunEnv } from './secretEnv'
import { withTelemetryOff } from './telemetryOffEnv'

export type CodingAgentApproveWrite = (name: string, args: Record<string, unknown>) => Promise<string | null>

export type CodingAgentProvider = 'claude-code' | 'copilot' | 'codex'

export function parseCodingAgentProvider(value: unknown): CodingAgentProvider | null {
  if (value === undefined || value === null || value === '') return 'claude-code'
  if (value === 'claude-code' || value === 'copilot' || value === 'codex') return value
  return null
}

/** Reject a prompt that a spawn hook placed in argv, where `ps` can read it. */
export function assertPromptNotInArgv(args: readonly string[], prompt: string): void {
  const needle = prompt.trim()
  if (needle.length < 4) return
  if (args.some((arg) => arg.includes(needle))) throw new Error('The prompt must stay out of the process arguments.')
}

function claudeMcpToolName(name: string): string {
  return `mcp__poutine__${name}`
}

/** Poutine chat tools, as Claude names an MCP tool from the `poutine` server.
 *  `query_browser_history` is included only when consent is on. */
export function claudeOfferedTools(options?: { includeBrowserHistory?: boolean }): string[] {
  return codingAgentChatToolNames(options).map(claudeMcpToolName)
}

const claudeToolRefusal = 'Poutine allows only its chat-tool allowlist. A write waits for the approval dialog.'

type RunServerOptions = { includeBrowserHistory?: boolean; servers?: readonly RunMcpServer[] }

/** The run's list: "MCP servers for Poutine runs", or the default when the caller has none. */
function runServerList(options?: RunServerOptions): readonly RunMcpServer[] {
  return options?.servers ?? defaultRunMcpServers
}

/** Claude's `allowedTools`: Poutine's chat tools when they are on the list, and every tool of each added server (Poutine asks at tools/call). */
export function claudeAllowedTools(options?: RunServerOptions): string[] {
  const servers = runServerList(options)
  return [
    ...(servers.some((server) => server.kind === 'poutine') ? claudeOfferedTools(options) : []),
    ...servers.filter((server) => server.kind !== 'poutine').map((server) => `mcp__${server.name}`),
  ]
}

/** Allow a Poutine MCP chat tool or an added server's tool on the run's list. Refuse Read, Grep, Glob, Bash, and every other name. */
export function claudeToolPermission(toolName: string, options?: RunServerOptions): PermissionResult {
  const allowed = claudeAllowedTools(options)
  if (allowed.includes(toolName) || allowed.some((entry) => !entry.startsWith('mcp__poutine__') && toolName.startsWith(`${entry}__`))) return { behavior: 'allow' }
  return { behavior: 'deny', message: claudeToolRefusal }
}

/** Every server of the run's list at Poutine's address with the run's bearer: no CLI starts an added server itself. */
function claudeMcpServers(input: { mcpUrl: string; mcpToken: string } & RunServerOptions): NonNullable<Options['mcpServers']> {
  return Object.fromEntries(runServerList(input).map((server) => [server.name, {
    type: 'http' as const,
    url: server.kind === 'poutine' ? input.mcpUrl : addedMcpServerUrl(input.mcpUrl, server.name),
    headers: { Authorization: `Bearer ${input.mcpToken}` },
    alwaysLoad: true,
    timeout: codingAgentToolCallTimeoutMs,
  }]))
}

/**
 * Built-in tools stay empty (`tools: []` disables them). `allowedTools` is
 * only `mcp__poutine__*`. `settingSources: []` is the SDK isolation mode:
 * user, project, and local settings are not loaded, so `~/.claude` and a
 * vault `.claude` directory cannot add tools, plugins, skills, or MCP
 * servers. `strictMcpConfig` keeps the server list to `mcpServers`.
 */
export function claudeQueryOptions(input: {
  cwd: string
  env: Record<string, string>
  mcpUrl: string
  mcpToken: string
  /** The pinned native binary, outside app.asar (electron/codingAgentBinaries.ts). */
  claudeCodePath: string
  approveWrite?: CodingAgentApproveWrite
  includeBrowserHistory?: boolean
  /** "MCP servers for Poutine runs". Absent means the default list. */
  servers?: readonly RunMcpServer[]
  /** The chosen model alias and effort; '' each leaves the CLI's default. */
  runChoice?: CodingAgentRunChoice
}): Options {
  return {
    ...(input.runChoice?.model ? { model: input.runChoice.model } : {}),
    ...(input.runChoice?.effort ? { effort: input.runChoice.effort as NonNullable<Options['effort']> } : {}),
    cwd: input.cwd,
    pathToClaudeCodeExecutable: input.claudeCodePath,
    tools: [],
    allowedTools: claudeAllowedTools(input),
    disallowedTools: [...codingAgentDisallowedTools],
    permissionMode: 'dontAsk',
    permissionPrompts: 'none',
    allowDangerouslySkipPermissions: false,
    settingSources: [],
    strictMcpConfig: true,
    includePartialMessages: true,
    verbatimPrompts: true,
    skills: [],
    plugins: [],
    canUseTool: async (toolName, toolInput) => {
      const permission = claudeToolPermission(toolName, input)
      if (permission.behavior !== 'allow') return permission
      if (!toolName.startsWith('mcp__poutine__')) return permission
      const name = toolName.slice('mcp__poutine__'.length)
      const tool = chatToolByName(name)
      const args = toolInput && typeof toolInput === 'object' ? toolInput : {}
      if (!tool || tool.annotations.readOnlyHint || Object.keys(args).length === 0 || !input.approveWrite) return permission
      const approvalId = await input.approveWrite(name, args)
      if (!approvalId) return { behavior: 'deny', message: 'The write was not approved.' }
      return permission
    },
    env: withTelemetryOff(input.env),
    mcpServers: claudeMcpServers(input),
  }
}

/**
 * GitHub Copilot runs as the user's own CLI: the default
 * `~/.copilot` home (or the user's COPILOT_HOME), the Keychain login, and the
 * CLI's own telemetry and session history. The runtime is the pinned one
 * outside app.asar. MCP servers come only from the run's list
 * (`copilotSessionConfig`, electron/runMcpServerList.ts).
 */
export function copilotClientOptions(input: {
  cwd: string
  env: Record<string, string>
  runtimePath: string
}): CopilotClientOptions {
  // A token (saved in Settings → Coding agents, or exported) goes through the SDK's own token option: the runtime
  // otherwise keeps the stored CLI login over COPILOT_GITHUB_TOKEN. The SDK hands it over in the child's environment.
  const { COPILOT_GITHUB_TOKEN: token, ...env } = input.env
  return {
    connection: { kind: 'stdio', path: input.runtimePath },
    workingDirectory: input.cwd,
    env: userCodingAgentCliEnv(env),
    enableRemoteSessions: false,
    ...(token?.trim() ? { gitHubToken: token.trim(), useLoggedInUser: false } : { useLoggedInUser: true }),
  }
}

export function copilotPermissionDecision(request: PermissionRequest, options?: { includeBrowserHistory?: boolean }): PermissionRequestResult {
  const names = new Set(codingAgentChatToolNames(options))
  if (request.kind === 'mcp' && request.serverName === 'poutine' && request.toolName && names.has(request.toolName)) {
    return { kind: 'approve-once' }
  }
  return { kind: 'reject', feedback: claudeToolRefusal }
}

/** One run server as a Copilot session `mcpServers` entry, at Poutine's address: no CLI starts an added server itself. */
function copilotServerConfig(server: RunMcpServer, poutine: { url: string; token: string; tools: string[] }): NonNullable<SessionConfig['mcpServers']>[string] {
  const headers = { Authorization: `Bearer ${poutine.token}` }
  const timeout = codingAgentToolCallTimeoutMs
  if (server.kind === 'poutine') return { type: 'http', url: poutine.url, headers, tools: poutine.tools, timeout }
  return { type: 'http', url: addedMcpServerUrl(poutine.url, server.name), headers, tools: ['*'], timeout }
}

/** An added server's tool runs on: Poutine's MCP server shows the approval dialog at tools/call unless the server is trusted. */
function addedServerPermission(request: PermissionRequest, servers: readonly RunMcpServer[]): PermissionRequestResult {
  if (request.kind !== 'mcp') return { kind: 'reject', feedback: claudeToolRefusal }
  if (!servers.some((entry) => entry.kind !== 'poutine' && entry.name === request.serverName)) return { kind: 'reject', feedback: 'This MCP server is not in MCP servers for Poutine runs.' }
  return { kind: 'approve-once' }
}

/**
 * The session gets exactly the run's MCP servers: `mcpServers` adds them and
 * `disabledMcpServers` switches off every other server the runtime listed
 * (electron/runMcpServerList.ts). Built-in and custom tools stay off.
 */
export function copilotSessionConfig(input: {
  cwd: string
  mcpUrl: string
  mcpToken: string
  servers: readonly RunMcpServer[]
  disabledMcpServers: readonly string[]
  approveWrite?: CodingAgentApproveWrite
  includeBrowserHistory?: boolean
  /** The chosen model id and reasoning effort; '' each leaves the account's default. */
  runChoice?: CodingAgentRunChoice
}): SessionConfig {
  const tools = codingAgentChatToolNames(input)
  const poutine = { url: input.mcpUrl, token: input.mcpToken, tools }
  const hasPoutine = input.servers.some((server) => server.kind === 'poutine')
  const hasAdded = input.servers.some((server) => server.kind !== 'poutine')
  return {
    ...(input.runChoice?.model ? { model: input.runChoice.model } : {}),
    ...(input.runChoice?.effort ? { reasoningEffort: input.runChoice.effort as NonNullable<SessionConfig['reasoningEffort']> } : {}),
    streaming: true,
    enableConfigDiscovery: false,
    skipCustomInstructions: true,
    enableExperimentalMode: false,
    customAgentsLocalOnly: true,
    manageScheduleEnabled: false,
    requestCanvasRenderer: false,
    requestExtensions: false,
    enableMcpApps: false,
    enableFileChangeTracking: false,
    includedBuiltinSkills: [],
    skillDirectories: [],
    infiniteSessions: { enabled: false },
    // Poutine signs in to an added address server itself and keeps that token in the secret store (safeStorage,
    // electron/runMcpServerCredentials.ts); the CLI only sees Poutine's address with the run bearer, so it holds no
    // OAuth token worth persisting, and 'persistent' would put one in the OS keychain outside the secret store.
    mcpOAuthTokenStorage: 'in-memory',
    workingDirectory: input.cwd,
    availableTools: [...(hasPoutine ? tools.map((name) => `mcp:${poutineRunMcpServerName}-${name}`) : []), ...(hasAdded ? ['mcp:*'] : [])],
    excludedTools: ['builtin:*', 'custom:*'],
    mcpServers: Object.fromEntries(input.servers.map((server) => [server.name, copilotServerConfig(server, poutine)])),
    disabledMcpServers: [...input.disabledMcpServers],
    onPermissionRequest: async (request) => {
      if (request.kind === 'mcp' && request.serverName !== poutineRunMcpServerName) return addedServerPermission(request, input.servers)
      const decision = copilotPermissionDecision(request, input)
      if (decision.kind !== 'approve-once') return decision
      if (request.kind === 'shell' || request.kind === 'read') {
        return { kind: 'reject', feedback: claudeToolRefusal }
      }
      const toolName = request.kind === 'mcp' ? request.toolName : undefined
      const tool = toolName ? chatToolByName(toolName) : undefined
      const args = permissionArgs(request)
      if (!tool || tool.annotations.readOnlyHint || !args || !input.approveWrite) return decision
      const approvalId = await input.approveWrite(tool.name, args)
      if (!approvalId) return { kind: 'reject', feedback: 'The write was not approved.' }
      return decision
    },
  }
}

function permissionArgs(request: PermissionRequest): Record<string, unknown> | null {
  if (!('args' in request)) return null
  const args = (request as { args?: unknown }).args
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  if (Object.keys(args).length === 0) return null
  return args as Record<string, unknown>
}

/**
 * Codex features a run keeps off. MCP servers are `--config` overrides (electron/runMcpServerList.ts).
 * `plugins`, `remote_plugin` and `apps` bring MCP servers from installed plugins and ChatGPT apps
 * that the user's `mcp_servers` table does not hold, so the run switches those sources off whole
 * (a plugin's server cannot be switched off by name: Codex 0.163.0 then refuses its config).
 */
const codexRunFeatures = {
  plugins: false,
  remote_plugin: false,
  apps: false,
  shell_tool: false,
  unified_exec: false,
  browser_use: false,
  computer_use: false,
  image_generation: false,
  multi_agent: false,
  hooks: false,
  view_image: false,
} as const

/** `codexRunFeatures` as `--config` values, for the listings, so they see the servers the run gets. */
export function codexFeatureOverrides(): string[] {
  return Object.entries(codexRunFeatures).map(([name, on]) => `features.${name}=${on}`)
}

/**
 * Codex runs as the user's own CLI: its own CODEX_HOME,
 * login, history and telemetry settings. Thread options stay read-only.
 * `mcpOverrides` adds the run's servers and switches every other one off;
 * `env` replaces the CLI environment, so it carries the bearer variable.
 */
export function codexLaunchConfig(input: {
  cwd: string
  env: Record<string, string>
  mcpToken: string
  /** `--config` values from electron/runMcpServerList.ts: the run's servers, then the switch-offs. */
  mcpOverrides: readonly string[]
  /** The pinned CLI, outside app.asar (electron/codingAgentBinaries.ts). */
  codexPath: string
  /** The chosen model id and reasoning level; '' each leaves the CLI's default. */
  runChoice?: CodingAgentRunChoice
}): { options: CodexOptions; thread: ThreadOptions } {
  const apiKey = codexApiKey(input.env)
  assertCredentialsNotInArgv(input.mcpOverrides, [input.mcpToken, apiKey ?? ''])
  return {
    options: {
      env: codexRunEnv(input.env, input.mcpToken),
      ...(apiKey ? { apiKey } : {}),
      codexPathOverride: input.codexPath,
      config: { features: { ...codexRunFeatures } },
      configOverrides: [codexProjectTrustOverride(input.cwd), ...input.mcpOverrides],
    },
    thread: {
      ...(input.runChoice?.model ? { model: input.runChoice.model } : {}),
      ...(input.runChoice?.effort ? { modelReasoningEffort: input.runChoice.effort as NonNullable<ThreadOptions['modelReasoningEffort']> } : {}),
      workingDirectory: input.cwd,
      skipGitRepoCheck: true,
      sandboxMode: 'read-only',
      approvalPolicy: 'never',
      networkAccessEnabled: false,
      webSearchMode: 'disabled',
    },
  }
}

/**
 * A Windows vault path uses `\` as a separator. Codex's project key is a quoted
 * POSIX-shaped path, so those separators fold to `/`. A backslash that is part of
 * a POSIX path stays, and still refuses the run: it would break out of the quotes.
 */
function codexTrustPath(cwd: string): string {
  if (/^[A-Za-z]:[\\/]/u.test(cwd) || cwd.startsWith('\\\\')) return slashPath(cwd)
  return cwd
}

/** A previously trusted vault must not load its project config for this run. */
export function codexProjectTrustOverride(cwd: string): string {
  const path = codexTrustPath(cwd)
  if ((!path.startsWith('/') && !/^[A-Za-z]:\//u.test(path)) || path.includes('"') || path.includes('\n') || path.includes('\\')) {
    throw new Error('This vault path cannot be marked untrusted for Codex, so the run was refused.')
  }
  return `projects."${path}".trust_level="untrusted"`
}
