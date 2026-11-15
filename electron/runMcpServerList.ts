/**
 * The MCP servers of one GitHub Copilot or OpenAI Codex run (SEC-10). Both CLIs run with the user's own home, login and config,
 * and neither can replace its MCP server list: Codex merges `--config`
 * overrides into the user's `mcp_servers` table, and the Copilot runtime
 * loads `~/.copilot/mcp-config.json` and its built-in servers whatever the
 * session asks (checked against @openai/codex 0.163.0 and
 * @github/copilot-sdk 1.0.24). So a run:
 *
 * 1. lists the servers the CLI would start, with the run's own overrides;
 * 2. adds the "MCP servers for Poutine runs" list and switches every other
 *    name off (Codex `mcp_servers.<name>.enabled=false`, Copilot
 *    `disabledMcpServers`). A listing that fails refuses the run;
 * 3. once the run started, reads the servers again and stops the run when
 *    any server is on that is not on the list (a server added between the
 *    listing and the run), or a listed one is not at Poutine's address.
 *
 * Every server of the list is reached through Poutine's own MCP server: the
 * chat tools at its `/mcp` address, each added server at `/mcp/<name>`
 * (electron/addedMcpServers.ts starts it), so one approval path covers every
 * CLI. No CLI starts an added server itself.
 */
import { tomlBasicString } from '../src/domain/tomlReader'
import { codingAgentToolCallTimeoutMs } from '../src/domain/chatToolApproval'
import { isRunMcpServerName, type RunMcpServer } from '../src/domain/runMcpServers'
import { runCommand } from './commandRunner'
import { addedMcpServerUrl } from './codingAgentMcp'
import { markdownTextLines } from '../src/domain/markdownLineEndings'

const codexListTimeoutMs = 30_000

export type ListedMcpServer = {
  name: string
  enabled: boolean
  /** Codex: `stdio` or `streamable_http`. */
  transport?: { type?: string; command?: string; args?: string[]; url?: string }
}

export type PoutineServerAddress = {
  url: string
  /** Codex reads the bearer from this variable; the token never lands in argv. */
  bearerTokenEnvVar: string
  tools: readonly string[]
}

function tomlStringArray(values: readonly string[]): string {
  return `[${values.map(tomlBasicString).join(', ')}]`
}

/** The `--config` values that add the run's servers to Codex, each at Poutine's address with the run's bearer variable. */
export function codexRunServerOverrides(servers: readonly RunMcpServer[], poutine: PoutineServerAddress): string[] {
  return servers.flatMap((server) => {
    const key = `mcp_servers.${server.name}`
    const url = server.kind === 'poutine' ? poutine.url : addedMcpServerUrl(poutine.url, server.name)
    return [
      `${key}.url=${tomlBasicString(url)}`,
      `${key}.bearer_token_env_var=${tomlBasicString(poutine.bearerTokenEnvVar)}`,
      ...(server.kind === 'poutine' ? [`${key}.enabled_tools=${tomlStringArray(poutine.tools)}`] : []),
      `${key}.tool_timeout_sec=${Math.ceil(codingAgentToolCallTimeoutMs / 1000)}`,
      `${key}.enabled=true`,
    ]
  })
}

/** `-c mcp_servers.<name>.enabled=false` for every listed server that is not on the run's list. */
export function codexSwitchOffOverrides(listed: readonly ListedMcpServer[], servers: readonly RunMcpServer[]): string[] {
  const keep = new Set(servers.map((server) => server.name))
  return listed.filter((server) => !keep.has(server.name)).map((server) => {
    if (!isRunMcpServerName(server.name)) {
      throw new Error(`OpenAI Codex has an MCP server named ${JSON.stringify(server.name)} that Poutine cannot switch off, so the run was refused.`)
    }
    return `mcp_servers.${server.name}.enabled=false`
  })
}

/** Copilot `disabledMcpServers`: every listed name that is not on the run's list. */
export function copilotSwitchOffNames(listed: readonly string[], servers: readonly RunMcpServer[]): string[] {
  const keep = new Set(servers.map((server) => server.name))
  return [...new Set(listed)].filter((name) => !keep.has(name))
}

function sameTransport(server: RunMcpServer, listed: ListedMcpServer, poutineUrl: string): boolean {
  const transport = listed.transport
  if (!transport) return true
  return transport.type === 'streamable_http' && transport.url === (server.kind === 'poutine' ? poutineUrl : addedMcpServerUrl(poutineUrl, server.name))
}

/**
 * The servers a run may have on are exactly its list. Throws a refusal naming
 * every other server that is on, and every listed server whose command or
 * address is not the one Poutine set.
 */
export function assertOnlyRunServers(label: string, listed: readonly ListedMcpServer[], servers: readonly RunMcpServer[], poutineUrl: string): void {
  const byName = new Map(servers.map((server) => [server.name, server]))
  const extra = listed.filter((server) => server.enabled && !byName.has(server.name)).map((server) => server.name)
  if (extra.length > 0) {
    throw new Error(`${label} had MCP servers on that are not in MCP servers for Poutine runs (${extra.join(', ')}), so the run was stopped.`)
  }
  const changed = listed.filter((server) => {
    const own = byName.get(server.name)
    return own && server.enabled && !sameTransport(own, server, poutineUrl)
  }).map((server) => server.name)
  if (changed.length > 0) {
    throw new Error(`${label} would start ${changed.join(', ')} at an address that is not Poutine's, so the run was stopped.`)
  }
}

function parseCodexList(stdout: string): ListedMcpServer[] {
  let value: unknown
  try {
    value = JSON.parse(stdout)
  } catch {
    throw new Error('OpenAI Codex listed its MCP servers in a form Poutine cannot read, so the run was refused.')
  }
  if (!Array.isArray(value)) throw new Error('OpenAI Codex listed its MCP servers in a form Poutine cannot read, so the run was refused.')
  return value.map((entry) => {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {}
    if (typeof record.name !== 'string') throw new Error('OpenAI Codex listed an MCP server without a name, so the run was refused.')
    const transport = record.transport && typeof record.transport === 'object' ? (record.transport as Record<string, unknown>) : {}
    return {
      name: record.name,
      enabled: record.enabled !== false,
      transport: {
        ...(typeof transport.type === 'string' ? { type: transport.type } : {}),
        ...(typeof transport.command === 'string' ? { command: transport.command } : {}),
        ...(Array.isArray(transport.args) ? { args: transport.args.filter((arg): arg is string => typeof arg === 'string') } : {}),
        ...(typeof transport.url === 'string' ? { url: transport.url } : {}),
      },
    }
  })
}

/**
 * `codex -c … mcp list --json` in the run's folder and environment: the
 * servers this Codex would start with these overrides. A failure refuses the run.
 */
export async function listCodexMcpServers(input: { codexPath: string; cwd: string; env: Record<string, string>; overrides: readonly string[] }): Promise<ListedMcpServer[]> {
  const args = [...input.overrides.flatMap((override) => ['--config', override]), 'mcp', 'list', '--json']
  const result = await runCommand(input.codexPath, args, { cwd: input.cwd, userCliEnv: input.env, timeoutMs: codexListTimeoutMs })
  if (result.code !== 0) {
    const detail = markdownTextLines(result.stderr.trim()).find(Boolean) ?? ''
    throw new Error(`OpenAI Codex could not list its MCP servers, so the run was refused.${detail ? ` ${detail.slice(0, 300)}` : ''}`)
  }
  return parseCodexList(result.stdout)
}

/** What the run needs from a started Copilot client: its user config and built-in server names. */
export type CopilotMcpListingClient = {
  rpc: { mcp: { config: { list: () => Promise<{ servers: Record<string, unknown> }> } } }
  /** Internal to the SDK (`mcp.listBuiltinServerNames`), so it is reached by this narrow type. */
  internalRpc: { mcp: { listBuiltinServerNames: () => Promise<{ names: string[] }> } }
}

/** Every server name a Copilot session would start unless switched off: user config plus the runtime's own. */
export async function listCopilotMcpServerNames(client: CopilotMcpListingClient): Promise<string[]> {
  try {
    const [config, builtin] = await Promise.all([client.rpc.mcp.config.list(), client.internalRpc.mcp.listBuiltinServerNames()])
    if (!config || typeof config.servers !== 'object' || !Array.isArray(builtin?.names)) throw new Error('unreadable')
    return [...Object.keys(config.servers), ...builtin.names.filter((name): name is string => typeof name === 'string')]
  } catch {
    throw new Error('GitHub Copilot could not list its MCP servers, so the run was refused.')
  }
}

/** A live observation that means the server runs or is starting. */
const liveStatuses = new Set(['connected', 'pending', 'needs-auth'])

export type CopilotConfiguredServers = { servers: Array<{ name: string; enabled: boolean; live?: { status?: string } }> }

/** A session's effective servers, read once it started: an entry is on when enabled or already running. */
export async function listCopilotSessionServers(session: { rpc: { mcp: { listConfigured: () => Promise<CopilotConfiguredServers> } } }): Promise<ListedMcpServer[]> {
  let configured: CopilotConfiguredServers
  try {
    configured = await session.rpc.mcp.listConfigured()
  } catch {
    throw new Error('GitHub Copilot could not list the MCP servers of this run, so the run was stopped.')
  }
  if (!Array.isArray(configured?.servers)) throw new Error('GitHub Copilot could not list the MCP servers of this run, so the run was stopped.')
  return configured.servers.map((server) => ({
    name: server.name,
    enabled: server.enabled || liveStatuses.has(server.live?.status ?? ''),
  }))
}

