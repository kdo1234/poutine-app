/**
 * Main's side of "MCP servers for Poutine runs" (src/domain/runMcpServers.ts,
 * SEC-1, SEC-10). The setting names programs Poutine starts for every coding-agent run,
 * so the renderer cannot write it through `app:writeSettings`: it goes
 * through `coding-agent:set-mcp-servers`, which validates the list and asks
 * the user in a native dialog before a server is added, changed or trusted.
 * The same module words the native question main asks before a tool of an
 * untrusted added server runs.
 */
import {
  parseRunMcpServers,
  runMcpServerSummary,
  runMcpServersFromSettings,
  runMcpServersNeedingConfirmation,
  runMcpServersSettingsKey,
  type AddedRunMcpServer,
  type RunMcpServer,
} from '../src/domain/runMcpServers'

export type NativeQuestion = { message: string; detail: string; confirmLabel: string; cancelLabel?: string }

/** The question before the servers in `servers` may start in a run. */
function runMcpServersQuestion(servers: readonly AddedRunMcpServer[]): NativeQuestion {
  const lines = servers.map((server) => `${server.name}: ${runMcpServerSummary(server)}${server.trusted ? ' (trusted: its tools run without asking)' : ''}`)
  return {
    message: servers.length === 1 ? `Let coding-agent runs start ${servers[0]?.name ?? ''}?` : 'Let coding-agent runs start these MCP servers?',
    detail: `${lines.join('\n')}\n\nEvery Claude Code, GitHub Copilot and OpenAI Codex run Poutine starts will start this with your account's access to files and the network, outside the Claude Code sandbox.`,
    confirmLabel: 'Allow',
  }
}

function shownArguments(args: Record<string, unknown>): string {
  try {
    return JSON.stringify(args, null, 2) ?? '{}'
  } catch {
    // best-effort: arguments that cannot be shown stay a placeholder
    return '(arguments that cannot be shown)'
  }
}

/** The question before one tool of an added server that is not trusted runs. */
export function runMcpToolQuestion(agent: string, request: { server: string; tool: string; args: Record<string, unknown> }): NativeQuestion {
  const args = shownArguments(request.args)
  return {
    message: `${agent} wants to run ${request.tool} from ${request.server}.`,
    detail: `${args.length > 2000 ? `${args.slice(0, 2000)}\n(cut)` : args}\n\nMark ${request.server} trusted in Settings to skip this question.`,
    confirmLabel: 'Run',
  }
}

/** The question before the browser opens the sign-in page of an added address server. */
export function runMcpSignInQuestion(server: string, host: string): NativeQuestion {
  return {
    message: `Sign in to ${server} at ${host}?`,
    detail: `Poutine opens ${host} in your browser. The sign-in it gets is kept on this device and sent only to ${server}'s address.`,
    confirmLabel: 'Open the sign-in page',
  }
}

/**
 * Validates `value` and stores it once the user confirmed every new, changed
 * or newly trusted server. A refused or cancelled change stores nothing.
 */
export async function saveRunMcpServers(input: {
  value: unknown
  settings: Record<string, unknown>
  confirm: (question: NativeQuestion) => Promise<boolean>
  write: (patch: Record<string, unknown>) => Promise<void>
  /** Forgets the saved headers and sign-in of every server the stored list does not keep at their address (electron/runMcpServerCredentials.ts). */
  forgetCredentials?: (servers: readonly RunMcpServer[]) => Promise<void>
}): Promise<{ ok: true; servers: RunMcpServer[] } | { ok: false; reason: 'declined' }> {
  const parsed = parseRunMcpServers(input.value)
  // A list Settings should never send (a bad address, a duplicate name) rejects with the parser's sentence.
  if (!parsed.ok) throw new Error(parsed.reason)
  const current = runMcpServersFromSettings(input.settings)
  const needing = runMcpServersNeedingConfirmation(current.ok ? current.servers : [], parsed.servers)
  if (needing.length > 0 && !(await input.confirm(runMcpServersQuestion(needing)))) {
    return { ok: false, reason: 'declined' }
  }
  await input.write({ [runMcpServersSettingsKey]: parsed.servers })
  await input.forgetCredentials?.(parsed.servers)
  return { ok: true, servers: parsed.servers }
}

/** Main refuses a renderer settings write that names this key (SEC-1). */
export function assertRendererLeavesRunMcpServers(keys: readonly string[]): void {
  if (keys.includes(runMcpServersSettingsKey)) {
    throw new Error('MCP servers for Poutine runs change only through Settings, which asks before a server is added.')
  }
}
