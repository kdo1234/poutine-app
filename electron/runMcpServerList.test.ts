import { describe, expect, it } from 'vitest'
import { defaultRunMcpServers, type RunMcpServer } from '../src/domain/runMcpServers'
import {
  assertOnlyRunServers,
  codexRunServerOverrides,
  codexSwitchOffOverrides,
  copilotSwitchOffNames,
  listCopilotMcpServerNames,
  listCopilotSessionServers,
  type CopilotMcpListingClient,
} from './runMcpServerList'

const poutineUrl = 'http://127.0.0.1:9/mcp'
const servers: RunMcpServer[] = [
  ...defaultRunMcpServers,
  { kind: 'command', name: 'files', command: 'npx', args: ['files-mcp', '--root', '/a b'], trusted: false },
  { kind: 'url', name: 'docs', url: 'https://docs.example/mcp', trusted: true },
]

describe('MCP servers of a Copilot or Codex run (SEC-10)', () => {
  it('adds every run server to Codex at Poutine\'s address, the bearer only as a variable name, so Codex never starts an added one', () => {
    const overrides = codexRunServerOverrides(servers, { url: poutineUrl, bearerTokenEnvVar: 'POUTINE_MCP_TOKEN', tools: ['query_people', 'create_object'] })
    expect(overrides).toEqual([
      'mcp_servers.poutine.url="http://127.0.0.1:9/mcp"',
      'mcp_servers.poutine.bearer_token_env_var="POUTINE_MCP_TOKEN"',
      'mcp_servers.poutine.enabled_tools=["query_people", "create_object"]',
      'mcp_servers.poutine.tool_timeout_sec=86400',
      'mcp_servers.poutine.enabled=true',
      'mcp_servers.files.url="http://127.0.0.1:9/mcp/files"',
      'mcp_servers.files.bearer_token_env_var="POUTINE_MCP_TOKEN"',
      'mcp_servers.files.tool_timeout_sec=86400',
      'mcp_servers.files.enabled=true',
      'mcp_servers.docs.url="http://127.0.0.1:9/mcp/docs"',
      'mcp_servers.docs.bearer_token_env_var="POUTINE_MCP_TOKEN"',
      'mcp_servers.docs.tool_timeout_sec=86400',
      'mcp_servers.docs.enabled=true',
    ])
    const browser = codexRunServerOverrides(defaultRunMcpServers, { url: poutineUrl, bearerTokenEnvVar: 'T', tools: ['query_browser_history'] })
    expect(browser.join('\n')).toContain('query_browser_history')
  })

  it('switches off every listed server that is not on the run list, on or off', () => {
    const listed = [
      { name: 'poutine', enabled: true },
      { name: 'gamma', enabled: true },
      { name: 'beta', enabled: false },
      { name: 'files', enabled: true },
    ]
    expect(codexSwitchOffOverrides(listed, servers)).toEqual(['mcp_servers.gamma.enabled=false', 'mcp_servers.beta.enabled=false'])
    expect(copilotSwitchOffNames(['userhome', 'github-mcp-server', 'userhome', 'docs'], servers)).toEqual(['userhome', 'github-mcp-server'])
    expect(() => codexSwitchOffOverrides([{ name: 'a.b', enabled: true }], servers)).toThrow(/cannot switch off/)
  })

  it('stops a run when a server is on that is not on the list, or is not at Poutine\'s address', () => {
    const ok = [
      { name: 'poutine', enabled: true, transport: { type: 'streamable_http', url: poutineUrl } },
      { name: 'files', enabled: true, transport: { type: 'streamable_http', url: `${poutineUrl}/files` } },
      { name: 'docs', enabled: true, transport: { type: 'streamable_http', url: `${poutineUrl}/docs` } },
      { name: 'gamma', enabled: false, transport: { type: 'stdio', command: 'gamma' } },
    ]
    expect(() => assertOnlyRunServers('OpenAI Codex', ok, servers, poutineUrl)).not.toThrow()
    expect(() => assertOnlyRunServers('OpenAI Codex', [...ok, { name: 'late', enabled: true }, { name: 'plugin', enabled: true }], servers, poutineUrl))
      .toThrow('OpenAI Codex had MCP servers on that are not in MCP servers for Poutine runs (late, plugin), so the run was stopped.')
    // The CLI starting the added server itself (its own command or address) would skip Poutine's approval.
    expect(() => assertOnlyRunServers('OpenAI Codex', [{ name: 'files', enabled: true, transport: { type: 'stdio', command: 'npx', args: ['files-mcp', '--root', '/a b'] } }], servers, poutineUrl))
      .toThrow("OpenAI Codex would start files at an address that is not Poutine's, so the run was stopped.")
    expect(() => assertOnlyRunServers('OpenAI Codex', [{ name: 'docs', enabled: true, transport: { type: 'streamable_http', url: 'https://docs.example/mcp' } }], servers, poutineUrl))
      .toThrow(/would start docs at an address/)
    expect(() => assertOnlyRunServers('OpenAI Codex', [{ name: 'poutine', enabled: true, transport: { type: 'streamable_http', url: 'http://127.0.0.1:1/x' } }], servers, poutineUrl))
      .toThrow(/would start poutine/)
  })

  it('lists a Copilot runtime\'s user and built-in servers, and refuses when either list fails', async () => {
    const client = (builtin: () => Promise<{ names: string[] }>): CopilotMcpListingClient => ({
      rpc: { mcp: { config: { list: async () => ({ servers: { userhome: {}, other: {} } }) } } },
      internalRpc: { mcp: { listBuiltinServerNames: builtin } },
    })
    await expect(listCopilotMcpServerNames(client(async () => ({ names: ['github-mcp-server'] })))).resolves.toEqual(['userhome', 'other', 'github-mcp-server'])
    await expect(listCopilotMcpServerNames(client(async () => { throw new Error('no such method') }))).rejects.toThrow('GitHub Copilot could not list its MCP servers, so the run was refused.')
  })

  it('reads a Copilot session\'s servers as on when enabled or already running', async () => {
    const session = (servers: Array<{ name: string; enabled: boolean; live?: { status?: string } }>) => ({ rpc: { mcp: { listConfigured: async () => ({ servers }) } } })
    await expect(listCopilotSessionServers(session([
      { name: 'poutine', enabled: true },
      { name: 'userhome', enabled: false, live: { status: 'not_configured' } },
      { name: 'plugin', enabled: false, live: { status: 'connected' } },
    ]))).resolves.toEqual([
      { name: 'poutine', enabled: true },
      { name: 'userhome', enabled: false },
      { name: 'plugin', enabled: true },
    ])
    await expect(listCopilotSessionServers({ rpc: { mcp: { listConfigured: async () => { throw new Error('x') } } } })).rejects.toThrow(/was stopped/)
  })
})
