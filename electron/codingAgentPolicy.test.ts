import { telemetryOffEnv } from './telemetryOffEnv'
import { describe, expect, it } from 'vitest'
import { codingAgentChatToolNames } from '../src/domain/codingAgentToolCatalog'
import { codingAgentDisallowedTools } from './codingAgentEnv'
import { defaultRunMcpServers, type RunMcpServer } from '../src/domain/runMcpServers'
import {
  assertPromptNotInArgv,
  claudeAllowedTools,
  claudeOfferedTools,
  claudeQueryOptions,
  claudeToolPermission,
  codexLaunchConfig,
  copilotClientOptions,
  copilotPermissionDecision,
  copilotSessionConfig,
} from './codingAgentPolicy'

const prompt = 'summarize my private notes'
const token = 'mcp-token-value'
const url = 'http://127.0.0.1:9/mcp'
const claudeCodePath = '/opt/pinned/claude'
const codexPath = '/opt/pinned/codex'
const claudeBuiltInRefusal = 'Poutine allows only its chat-tool allowlist. A write waits for the approval dialog.'
const added: RunMcpServer[] = [
  { kind: 'command', name: 'files', command: 'npx', args: ['files-mcp'], trusted: false },
  { kind: 'url', name: 'docs', url: 'https://docs.example/mcp', trusted: true },
]
const session = (extra?: Partial<Parameters<typeof copilotSessionConfig>[0]>) => copilotSessionConfig({
  cwd: '/vaults/one', mcpUrl: url, mcpToken: token, servers: defaultRunMcpServers, disabledMcpServers: [], ...extra,
})
const codex = (extra?: Partial<Parameters<typeof codexLaunchConfig>[0]>) => codexLaunchConfig({
  cwd: '/vaults/one', env: {}, mcpToken: token, mcpOverrides: [], codexPath, ...extra,
})

describe('coding agent SDK options', () => {
  it('starts every agent from its pinned binary; Claude Code runs with telemetry off, Copilot and Codex keep the user\'s own settings (IN2, SEC-10)', () => {
    const claude = claudeQueryOptions({ cwd: '/vaults/one', env: { PATH: '/usr/bin' }, mcpUrl: url, mcpToken: token, claudeCodePath })
    const copilot = copilotClientOptions({ cwd: '/vaults/one', env: { PATH: '/usr/bin', COPILOT_HOME: '/Users/example/.copilot' }, runtimePath: '/opt/pinned/copilot-runtime' })
    const launch = codex({ env: { PATH: '/usr/bin', CODEX_HOME: '/Users/example/.codex' } })
    expect(claude.pathToClaudeCodeExecutable).toBe(claudeCodePath)
    expect(launch.options.codexPathOverride).toBe(codexPath)
    expect(claude.env).toMatchObject({ ...telemetryOffEnv, PATH: '/usr/bin' })
    expect(copilot.env).toEqual({ PATH: '/usr/bin', COPILOT_HOME: '/Users/example/.copilot' })
    expect(launch.options.env).toEqual({ PATH: '/usr/bin', CODEX_HOME: '/Users/example/.codex', POUTINE_MCP_TOKEN: token })
    expect(session().enableSessionTelemetry).toBeUndefined()
    expect(launch.options.config).toEqual({ features: expect.any(Object) })
  })

  it('offers Claude Code only the Poutine chat tools and refuses Read, Grep, Glob, and Bash', async () => {
    const options = claudeQueryOptions({ cwd: '/vaults/one', env: { PATH: '/usr/bin' }, mcpUrl: url, mcpToken: token, claudeCodePath })
    const offered = claudeOfferedTools()
    expect(options.tools).toEqual([])
    expect(options.allowedTools).toEqual(offered)
    expect(offered).toEqual(codingAgentChatToolNames().map((name) => `mcp__poutine__${name}`))
    expect(offered.every((name) => name.startsWith('mcp__poutine__'))).toBe(true)
    expect(offered).toEqual(expect.arrayContaining(['mcp__poutine__create_object', 'mcp__poutine__update_object']))
    expect(claudeBuiltInRefusal.toLowerCase()).not.toContain('read-only')
    for (const tool of ['Read', 'Grep', 'Glob', 'Bash']) {
      expect(options.allowedTools).not.toContain(tool)
      expect(options.disallowedTools).toContain(tool)
      expect(claudeToolPermission(tool)).toEqual({ behavior: 'deny', message: claudeBuiltInRefusal })
      await expect(options.canUseTool?.(tool, {}, {} as never)).resolves.toEqual({ behavior: 'deny', message: claudeBuiltInRefusal })
    }
    expect(options.disallowedTools).toEqual([...codingAgentDisallowedTools])
    expect(claudeToolPermission('mcp__poutine__query_people')).toEqual({ behavior: 'allow' })
    await expect(options.canUseTool?.('mcp__poutine__query_people', {}, {} as never)).resolves.toEqual({ behavior: 'allow' })
    expect(claudeToolPermission('mcp__other__Read').behavior).toBe('deny')
    expect(options.permissionMode).toBe('dontAsk')
    expect(options.permissionPrompts).toBe('none')
    expect(options.allowDangerouslySkipPermissions).toBe(false)
    expect(options.strictMcpConfig).toBe(true)
    expect(options.settingSources).toEqual([])
    expect(options.skills).toEqual([])
    expect(options.plugins).toEqual([])
    expect(Object.keys(options.mcpServers ?? {})).toEqual(['poutine'])
    expect(JSON.stringify(options)).not.toContain(prompt)
    expect(JSON.stringify(options)).not.toContain('bypassPermissions')
    expect(options.mcpServers?.poutine).toMatchObject({ type: 'http', url, alwaysLoad: true })
    expect(assertPromptNotInArgv(['--print'], prompt)).toBeUndefined()
    expect(() => assertPromptNotInArgv(['--print', prompt], prompt)).toThrow(/process arguments/)
  })

  it('runs Copilot as the user\'s own CLI and approves only the Poutine chat tools', async () => {
    const client = copilotClientOptions({ cwd: '/vaults/one', env: { PATH: '/usr/bin' }, runtimePath: '/opt/pinned/copilot-runtime' })
    expect(client.mode).toBeUndefined()
    expect(client.baseDirectory).toBeUndefined()
    expect(client.useLoggedInUser).toBe(true)
    expect(client.gitHubToken).toBeUndefined()
    // A saved or exported token is the SDK's token option, not the stored CLI login, and leaves the child env.
    const withToken = copilotClientOptions({ cwd: '/vaults/one', env: { PATH: '/usr/bin', COPILOT_GITHUB_TOKEN: 'gho_saved' }, runtimePath: '/opt/pinned/copilot-runtime' })
    expect(withToken).toMatchObject({ gitHubToken: 'gho_saved', useLoggedInUser: false, env: { PATH: '/usr/bin' } })
    expect(withToken.env?.COPILOT_GITHUB_TOKEN).toBeUndefined()
    expect(client.connection).toEqual({ kind: 'stdio', path: '/opt/pinned/copilot-runtime' })
    expect(client.enableRemoteSessions).toBe(false)
    const config = session({ disabledMcpServers: ['github-mcp-server', 'mine'] })
    expect(config.excludedTools).toEqual(['builtin:*', 'custom:*'])
    expect(config.availableTools).toEqual(codingAgentChatToolNames().map((name) => `mcp:poutine-${name}`))
    expect(config.availableTools).toEqual(expect.arrayContaining(['mcp:poutine-create_object', 'mcp:poutine-update_object']))
    expect(Object.keys(config.mcpServers ?? {})).toEqual(['poutine'])
    expect(config.disabledMcpServers).toEqual(['github-mcp-server', 'mine'])
    expect(config.mcpServers?.poutine && 'tools' in config.mcpServers.poutine ? config.mcpServers.poutine.tools : undefined).toEqual(codingAgentChatToolNames())
    expect(config.trustWorkingDirectory).toBeUndefined()
    expect(config.cloud).toBeUndefined()
    expect(JSON.stringify(config)).not.toContain(prompt)
    expect(copilotPermissionDecision({
      kind: 'mcp', serverName: 'poutine', toolName: 'query_people', toolTitle: 'People', readOnly: true,
    })).toEqual({ kind: 'approve-once' })
    const outsideCatalog = {
      kind: 'mcp' as const, serverName: 'poutine', toolName: 'Bash', toolTitle: 'Bash', readOnly: false,
    }
    const shell = {
      kind: 'shell' as const,
      canOfferSessionApproval: false,
      commands: [{ identifier: 'echo', readOnly: true }],
      fullCommandText: 'echo hi',
      hasWriteFileRedirection: false,
      intention: 'print',
      possiblePaths: [],
      possibleUrls: [],
    }
    const invocation = { sessionId: 'sess_1' }
    expect(codingAgentChatToolNames()).not.toContain('Bash')
    expect(copilotPermissionDecision(outsideCatalog)).toEqual({ kind: 'reject', feedback: claudeBuiltInRefusal })
    expect(copilotPermissionDecision(shell)).toEqual({ kind: 'reject', feedback: claudeBuiltInRefusal })
    await expect(config.onPermissionRequest?.(outsideCatalog, invocation)).resolves.toEqual({ kind: 'reject', feedback: claudeBuiltInRefusal })
    await expect(config.onPermissionRequest?.(shell, invocation)).resolves.toEqual({ kind: 'reject', feedback: claudeBuiltInRefusal })
  })

  it('gives Copilot every added server at Poutine\'s address, where Poutine asks, and refuses a server off the list', async () => {
    const config = session({ servers: [...defaultRunMcpServers, ...added] })
    const headers = { Authorization: `Bearer ${token}` }
    expect(config.mcpServers).toEqual({
      poutine: expect.objectContaining({ type: 'http', url, headers }),
      files: { type: 'http', url: `${url}/files`, headers, tools: ['*'], timeout: 86_400_000 },
      docs: { type: 'http', url: `${url}/docs`, headers, tools: ['*'], timeout: 86_400_000 },
    })
    expect(config.availableTools).toContain('mcp:*')
    const invocation = { sessionId: 'sess_1' }
    const call = (serverName: string) => ({ kind: 'mcp' as const, serverName, toolName: 'read_file', toolTitle: 'Read', readOnly: false, args: { path: '/a' } })
    // The approval for an untrusted server is Poutine's dialog at tools/call (electron/codingAgentMcp.ts), for every CLI alike.
    await expect(config.onPermissionRequest?.(call('files'), invocation)).resolves.toEqual({ kind: 'approve-once' })
    await expect(config.onPermissionRequest?.(call('docs'), invocation)).resolves.toEqual({ kind: 'approve-once' })
    await expect(config.onPermissionRequest?.(call('github-mcp-server'), invocation)).resolves.toMatchObject({ kind: 'reject' })
  })

  it('gives Claude Code the run\'s list at Poutine\'s address, with each added server\'s tools allowed and the chat tools only when on', () => {
    const headers = { Authorization: `Bearer ${token}` }
    const options = claudeQueryOptions({ cwd: '/vaults/one', env: {}, mcpUrl: url, mcpToken: token, claudeCodePath, servers: [...defaultRunMcpServers, ...added] })
    expect(options.mcpServers).toEqual({
      // Every server outlasts the 2-minute approval dialog, so the agent never gives up on a write first.
      poutine: { type: 'http', url, headers, alwaysLoad: true, timeout: 86_400_000 },
      files: { type: 'http', url: `${url}/files`, headers, alwaysLoad: true, timeout: 86_400_000 },
      docs: { type: 'http', url: `${url}/docs`, headers, alwaysLoad: true, timeout: 86_400_000 },
    })
    expect(options.strictMcpConfig).toBe(true)
    expect(options.allowedTools).toEqual([...claudeOfferedTools(), 'mcp__files', 'mcp__docs'])
    expect(claudeToolPermission('mcp__files__read_file', { servers: added })).toEqual({ behavior: 'allow' })
    expect(claudeToolPermission('mcp__poutine__query_people', { servers: added }).behavior).toBe('deny')
    expect(claudeToolPermission('mcp__other__read_file', { servers: added }).behavior).toBe('deny')
    expect(claudeAllowedTools({ servers: added })).toEqual(['mcp__files', 'mcp__docs'])
  })

  it('keeps Codex read-only and puts the MCP token in the environment, not the config', () => {
    const overrides = ['mcp_servers.poutine.url="http://127.0.0.1:9/mcp"', 'mcp_servers.mine.enabled=false']
    const launch = codex({ env: { PATH: '/usr/bin', OPENAI_API_KEY: 'sk-test' }, mcpOverrides: overrides })
    expect(launch.thread).toMatchObject({
      sandboxMode: 'read-only',
      approvalPolicy: 'never',
      networkAccessEnabled: false,
      webSearchMode: 'disabled',
      workingDirectory: '/vaults/one',
    })
    expect(launch.thread.model).toBeUndefined()
    expect(launch.options.apiKey).toBe('sk-test')
    expect(launch.options.env?.POUTINE_MCP_TOKEN).toBe(token)
    expect(JSON.stringify(launch.options.config)).not.toContain(token)
    expect(launch.options.config?.features).toMatchObject({ shell_tool: false, unified_exec: false, browser_use: false })
    expect(JSON.stringify(launch)).not.toContain('danger-full-access')
    expect(JSON.stringify(launch)).not.toContain('workspace-write')
    expect(launch.options.configOverrides).toEqual(['projects."/vaults/one".trust_level="untrusted"', ...overrides])
    expect(() => codex({ cwd: '/vaults/"quoted' })).toThrow(/untrusted/)
    expect(() => codex({ cwd: '/vaults/back\\slash' })).toThrow(/untrusted/)
    expect(codex({ cwd: 'D:\\vaults\\one' }).options.configOverrides?.[0]).toBe('projects."D:/vaults/one".trust_level="untrusted"')
    expect(() => codex({ cwd: 'D:\\vaults\\"quoted' })).toThrow(/untrusted/)
    expect(codex().options.apiKey).toBeUndefined()
  })

  it('offers query_browser_history only when consent is on', async () => {
    const name = 'query_browser_history'
    const claudeName = `mcp__poutine__${name}`
    const hidden = claudeQueryOptions({ cwd: '/vaults/one', env: {}, mcpUrl: url, mcpToken: token, claudeCodePath })
    const shown = claudeQueryOptions({ cwd: '/vaults/one', env: {}, mcpUrl: url, mcpToken: token, claudeCodePath, includeBrowserHistory: true })
    expect(hidden.allowedTools).not.toContain(claudeName)
    expect(shown.allowedTools).toContain(claudeName)
    expect(claudeToolPermission(claudeName).behavior).toBe('deny')
    await expect(hidden.canUseTool?.(claudeName, {}, {} as never)).resolves.toEqual({
      behavior: 'deny',
      message: claudeBuiltInRefusal,
    })
    await expect(shown.canUseTool?.(claudeName, {}, {} as never)).resolves.toEqual({ behavior: 'allow' })

    const copilotHidden = session()
    const copilotShown = session({ includeBrowserHistory: true })
    const listed = (config: ReturnType<typeof copilotSessionConfig>) => (
      config.mcpServers?.poutine && 'tools' in config.mcpServers.poutine ? config.mcpServers.poutine.tools : []
    )
    expect(copilotHidden.availableTools).not.toContain(`mcp:poutine-${name}`)
    expect(listed(copilotHidden)).not.toContain(name)
    expect(copilotShown.availableTools).toContain(`mcp:poutine-${name}`)
    expect(listed(copilotShown)).toContain(name)
    const request = { kind: 'mcp' as const, serverName: 'poutine', toolName: name, toolTitle: 'History', readOnly: true }
    const invocation = { sessionId: 'sess_1' }
    expect(copilotPermissionDecision(request).kind).toBe('reject')
    await expect(copilotHidden.onPermissionRequest?.(request, invocation)).resolves.toMatchObject({ kind: 'reject' })
    await expect(copilotShown.onPermissionRequest?.(request, invocation)).resolves.toMatchObject({ kind: 'approve-once' })
  })

  it('keeps the CLI\'s MCP OAuth tokens in memory: every server is served at Poutine\'s address with the run bearer, and its sign-in lives in the secret store (SEC-1, SEC-10)', () => {
    const config = session({ servers: [...defaultRunMcpServers, ...added] })
    expect(config.mcpOAuthTokenStorage).toBe('in-memory')
    const entries = Object.values(config.mcpServers ?? {})
    expect(entries.length).toBeGreaterThan(1)
    for (const entry of entries) {
      expect(entry).toMatchObject({ type: 'http', headers: { Authorization: `Bearer ${token}` } })
      expect('url' in entry && entry.url.startsWith(url)).toBe(true)
    }
  })
})

describe('coding agent model and thinking level', () => {
  const choice = { model: 'opus', effort: 'high' }

  it('passes the chosen model and effort to each SDK', () => {
    const claude = claudeQueryOptions({ cwd: '/vaults/one', env: {}, mcpUrl: url, mcpToken: token, claudeCodePath, runChoice: choice })
    expect(claude.model).toBe('opus')
    expect(claude.effort).toBe('high')
    const copilot = session({ runChoice: { model: 'claude-sonnet-4.6', effort: 'xhigh' } })
    expect(copilot.model).toBe('claude-sonnet-4.6')
    expect(copilot.reasoningEffort).toBe('xhigh')
    const launched = codex({ runChoice: { model: 'gpt-6-luna', effort: 'minimal' } })
    expect(launched.thread.model).toBe('gpt-6-luna')
    expect(launched.thread.modelReasoningEffort).toBe('minimal')
  })

  it('leaves the SDK default when nothing is chosen', () => {
    const empty = { model: '', effort: '' }
    const claude = claudeQueryOptions({ cwd: '/vaults/one', env: {}, mcpUrl: url, mcpToken: token, claudeCodePath, runChoice: empty })
    expect('model' in claude || 'effort' in claude).toBe(false)
    const copilot = session({ runChoice: empty })
    expect('model' in copilot || 'reasoningEffort' in copilot).toBe(false)
    const launched = codex()
    expect('model' in launched.thread || 'modelReasoningEffort' in launched.thread).toBe(false)
  })
})
