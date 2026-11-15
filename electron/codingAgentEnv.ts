/**
 * Environment and built-in tool policy for the coding-agent providers
 * (Claude Code, GitHub Copilot, OpenAI Codex). The SDK option objects live in
 * electron/codingAgentPolicy.ts. The child still gets an allowlisted
 * environment: no NODE_OPTIONS, DYLD_*, ELECTRON_*, GIT_*, or POUTINE_* from
 * the app process. The per-run MCP bearer token is set on the Codex child by
 * the driver, not copied from the parent.
 *
 * Claude Code (SEC-3) gets no built-in tools. `tools: []` is the SDK's
 * empty built-in list (`@anthropic-ai/claude-agent-sdk` 0.3.306). The names
 * below are also disallowed, including Read, Grep, Glob, and Bash, and every
 * name in `LEGACY_TOOL_NAME_ALIASES`. The bundled
 * process is wrapped in the Seatbelt profile
 * (electron/claudeSandboxLaunch.ts). That profile may open TCP only to a
 * localhost model proxy. It is not network-free.
 */

/**
 * Every built-in name from `BUILTIN_TOOL_NAMES`, then every key of
 * `LEGACY_TOOL_NAME_ALIASES`, for @anthropic-ai/claude-agent-sdk 0.3.306.
 * A Claude run passes this as `disallowedTools`.
 */
export const codingAgentDisallowedTools: readonly string[] = [
  'Agent', 'Artifact', 'AskUserQuestion', 'Bash', 'ClaudeDesign', 'CronCreate', 'CronDelete', 'CronList',
  'Edit', 'EndConversation', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'Glob', 'Grep',
  'ListAgents', 'ListMcpResourcesTool', 'LSP', 'Monitor', 'NotebookEdit', 'OfferChromeSetup', 'PowerShell',
  'Projects', 'propose_skills', 'ProposeGoal', 'PushNotification', 'Read', 'ReadMcpResourceDirTool',
  'ReadMcpResourceTool', 'ReadNotifications', 'RemoteTrigger', 'ReportFindings', 'ScheduleWakeup',
  'SendFeedback', 'SendMessage', 'SendUserFile', 'SendUserMessage', 'ShareOnboardingGuide',
  'ShowOnboardingRolePicker', 'Skill', 'SubagentHandback', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskStop',
  'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WaitForMcpServers', 'WebFetch', 'WebSearch', 'Workflow', 'Write',
  'Task', 'KillShell', 'KillBash', 'ListPeers', 'Brief', 'ListMcpResources', 'ReadMcpResource', 'ReadMcpResourceDir',
]

type CodingAgentId = 'claude-code' | 'copilot' | 'codex'

/** Locale, home/path and proxy/CA names every agent gets. */
const baseNames = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'TERM', 'TZ',
  'LC_ALL', 'LC_COLLATE', 'LC_CTYPE', 'LC_MESSAGES', 'LC_MONETARY', 'LC_NUMERIC', 'LC_TIME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
]
/** Claude Code: Anthropic, Bedrock and Vertex sign-in. */
const claudeNames = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL', 'ANTHROPIC_VERTEX_PROJECT_ID',
  'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH', 'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_PROFILE', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE',
  'CLOUD_ML_REGION', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT',
]
/** OpenAI Codex sign-in. */
const codexNames = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID', 'CODEX_API_KEY', 'CODEX_HOME']
/** GitHub Copilot sign-in. */
const copilotNames = ['COPILOT_GITHUB_TOKEN', 'COPILOT_HOME', 'GH_TOKEN', 'GH_HOST', 'GITHUB_TOKEN']
const agentNames: Record<CodingAgentId, ReadonlySet<string>> = {
  'claude-code': new Set([...baseNames, ...claudeNames]),
  codex: new Set([...baseNames, ...codexNames]),
  copilot: new Set([...baseNames, ...copilotNames]),
}
/** Claude's Vertex region variables are one per model (`VERTEX_REGION_<model>`), so they are a prefix, for Claude only. */
const claudePrefixes = ['VERTEX_REGION_']

/** Allowlisted environment for one agent's child: locale, home/path, proxy/CA, and only that agent's own auth variables. */
export function codingAgentEnv(agent: CodingAgentId, inherited: NodeJS.ProcessEnv): Record<string, string> {
  const names = agentNames[agent]
  const prefixes = agent === 'claude-code' ? claudePrefixes : []
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && (names.has(name) || prefixes.some((prefix) => name.startsWith(prefix)))) env[name] = value
  }
  return env
}

/** Locale, home/path and proxy/CA only, with no agent's login: a sign-in CLI (`claude setup-token`) gets this. */
export function codingAgentNetworkEnv(inherited: NodeJS.ProcessEnv): Record<string, string> {
  const names = new Set(baseNames)
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && names.has(name)) env[name] = value
  }
  return env
}

/**
 * The environment of a launch of the user's own coding-agent CLI (OpenAI
 * Codex, GitHub Copilot): the allowlisted environment as is, so the CLI keeps
 * its own home, login and telemetry settings. Poutine's
 * internal children use `withTelemetryOff` instead; the
 * `child-spawn-without-telemetry-off` ratchet accepts this builder too.
 */
export function userCodingAgentCliEnv(env: Record<string, string>): Record<string, string> {
  return { ...env }
}

/**
 * The URL a coding-agent CLI talks to, for the system proxy lookup (electron/corporateNetwork.ts):
 * its configured base URL, else the provider's own API.
 */
export function codingAgentEndpoint(provider: CodingAgentId, env: Record<string, string>): string {
  switch (provider) {
    case 'claude-code':
      return env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
    case 'codex':
      return env.OPENAI_BASE_URL || 'https://api.openai.com'
    case 'copilot':
      return 'https://api.githubcopilot.com'
  }
}
