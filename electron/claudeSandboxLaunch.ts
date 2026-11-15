/**
 * Launch the Claude Code CLI through PoutineSandboxHelper (SEC-3).
 *
 * The second Seatbelt profile reads the vault, writes only the scratch
 * directory, and may open TCP only to loopback on two ports: the proxy port
 * (`--local-port`) and the run's own MCP server port (`--mcp-port`), which
 * serves the chat tools. The helper refuses to run anything this profile does
 * not name. The proxy (`electron/claudeConnectProxy.ts`) is the only path to the
 * model host; `NO_PROXY` names the MCP URL's loopback host so the CLI dials the
 * MCP server directly instead of asking the proxy, which refuses loopback.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { ensurePrivateDirectory, writeFileAtomicSync } from './atomicWrite'
import { assertCredentialsNotInArgv, secretEnvFileArgs, writeOwnerOnlyFile } from './secretEnv'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { claudeCodeNotInstalledMessage } from '../src/domain/codingAgentHarness'
import { isStrictLoopbackHostname, loopbackHostName } from '../src/domain/loopbackUrl'

const envKey = /^[A-Z_][A-Z0-9_]*$/u
const publicEnvKeys = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'TERM', 'TZ',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
])

function isPublicEnvKey(key: string): boolean {
  return publicEnvKeys.has(key) || key.startsWith('LC_')
}

const caFileKeys = ['SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'] as const

/**
 * The profile reads only the runtime, the vault and the scratch directory, so a CA file the
 * child is told to trust (a company root, electron/corporateNetwork.ts) is copied into the
 * scratch directory and the variable points at the copy. A file that does not exist is dropped.
 */
function caFilesInScratch(env: Record<string, string>, scratch: string): void {
  for (const key of caFileKeys) {
    const path = env[key]
    if (!path) continue
    if (!isAbsolute(path) || !existsSync(path)) {
      delete env[key]
      continue
    }
    const copy = join(ensurePrivateDirectory(join(scratch, 'ca')), `${key.toLowerCase()}-${basename(path)}`)
    writeFileAtomicSync(copy, readFileSync(path), { mode: 0o600 })
    env[key] = copy
  }
}

function headerSecrets(value: unknown, found: string[]): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) headerSecrets(item, found)
    return
  }
  const record = value as Record<string, unknown>
  const headers = record.headers
  if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
    for (const header of Object.values(headers as Record<string, unknown>)) {
      if (typeof header !== 'string') continue
      found.push(header)
      const bearer = /^Bearer\s+(\S+)/iu.exec(header)
      if (bearer?.[1] !== undefined) found.push(bearer[1])
    }
  }
  for (const child of Object.values(record)) {
    if (child !== headers) headerSecrets(child, found)
  }
}

/** Moves inline `--mcp-config` JSON onto an owner-only file so headers are not argv. */
function relocateInlineMcpConfigs(args: readonly string[], scratch: string): { args: string[]; secrets: string[] } {
  const out: string[] = []
  const secrets: string[] = []
  let fileIndex = 0
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    const inline = arg === '--mcp-config' ? args[index + 1] : arg.startsWith('--mcp-config=') ? arg.slice('--mcp-config='.length) : null
    if (inline === null || inline === undefined) {
      out.push(arg)
      continue
    }
    if (arg === '--mcp-config') index += 1
    const trimmed = inline.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      out.push(arg === '--mcp-config' ? '--mcp-config' : arg, ...(arg === '--mcp-config' ? [inline] : []))
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed) as unknown
    } catch {
      throw new Error('A credential must stay out of the process arguments.')
    }
    headerSecrets(parsed, secrets)
    const path = join(scratch, `mcp-config-${fileIndex}.json`)
    fileIndex += 1
    writeOwnerOnlyFile(path, JSON.stringify(parsed))
    if (arg.startsWith('--mcp-config=')) out.push(`--mcp-config=${path}`)
    else out.push('--mcp-config', path)
  }
  return { args: out, secrets }
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

/** The run's MCP server: an http URL on a loopback host with an explicit port. */
function loopbackMcpEndpoint(mcpUrl: string): { host: string; port: number } {
  let url: URL
  try {
    url = new URL(mcpUrl)
  } catch {
    throw new Error('The Claude Code MCP address is invalid.')
  }
  const port = Number(url.port)
  if (url.protocol !== 'http:' || !isStrictLoopbackHostname(url.hostname) || !validPort(port)) {
    throw new Error('The Claude Code MCP address must be http on a loopback port.')
  }
  return { host: url.hostname, port }
}

export type ClaudeSandboxLaunch = {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

/** The first `PATH` entry that contains `command`, or null when the name is not installed. */
function commandOnPath(command: string, pathEnv: string | undefined): string | null {
  if (!command || isAbsolute(command) || command.includes('/') || command.includes('\\')) return null
  for (const dir of (pathEnv ?? '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, command)
    if (existsSync(candidate)) return candidate
  }
  return null
}

function installedBinary(binary: string, pathEnv: string | undefined): string {
  const located = isAbsolute(binary) ? binary : commandOnPath(binary, pathEnv)
  if (!located) throw new Error(claudeCodeNotInstalledMessage)
  try {
    return realpathSync(located)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
    if (code === 'ENOENT') throw new Error(claudeCodeNotInstalledMessage, { cause: error })
    throw error
  }
}

/** Helper argv for one CLI run. Throws when the binary is not an installed path. */
export function claudeSandboxLaunch(options: {
  helper: string
  binary: string
  vault: string
  scratch: string
  proxyPort: number
  /** The run's own loopback MCP server (electron/codingAgentMcp.ts); the profile allows its port too. */
  mcpUrl: string
  args: readonly string[]
  env: Record<string, string>
}): ClaudeSandboxLaunch {
  if (!validPort(options.proxyPort)) throw new Error('The Claude Code proxy port is invalid.')
  const mcp = loopbackMcpEndpoint(options.mcpUrl)
  const binary = installedBinary(options.binary, options.env.PATH)
  const runtime = dirname(binary)
  const proxy = `http://127.0.0.1:${options.proxyPort}`
  const relocated = relocateInlineMcpConfigs(options.args, options.scratch)
  const publicEnv: Record<string, string> = {}
  const secretEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(options.env)) {
    if (!envKey.test(key) || key === 'HTTP_PROXY' || key === 'HTTPS_PROXY' || key === 'ALL_PROXY' || key === 'NO_PROXY') continue
    if (isPublicEnvKey(key)) publicEnv[key] = value
    else secretEnv[key] = value
  }
  caFilesInScratch(publicEnv, options.scratch)
  publicEnv.HOME = options.scratch
  publicEnv.TMPDIR = options.scratch
  // The CLI keeps its own temp folder under CLAUDE_CODE_TMPDIR, else /tmp/claude-<uid>, ignoring TMPDIR. The
  // profile hides /tmp, so the CLI exited 1 on "EEXIST: mkdir '/tmp/claude-501'" before it said anything.
  publicEnv.CLAUDE_CODE_TMPDIR = options.scratch
  publicEnv.HTTP_PROXY = proxy
  publicEnv.HTTPS_PROXY = proxy
  publicEnv.ALL_PROXY = proxy
  // Only the MCP URL's own host, plus the host name: the CLI dials the MCP server directly, never via the proxy.
  publicEnv.NO_PROXY = [...new Set([mcp.host, loopbackHostName])].join(',')
  const args = [
    'run',
    '--runtime', runtime,
    '--scratch', options.scratch,
    '--read-only', options.vault,
    '--work-dir', options.vault,
    '--local-port', String(options.proxyPort),
    '--mcp-port', String(mcp.port),
    '--cpu-seconds', '900',
    '--memory-mb', '2048',
    '--wall-seconds', '1800',
    '--max-processes', '32',
    '--max-file-mb', '1024',
  ]
  args.push(...secretEnvFileArgs(options.scratch, secretEnv))
  for (const [key, value] of Object.entries(publicEnv)) args.push('--env', `${key}=${value}`)
  args.push('--', binary, ...relocated.args)
  assertCredentialsNotInArgv(args, [...relocated.secrets, ...Object.values(secretEnv)])
  return { file: options.helper, args, cwd: options.scratch, env: {} }
}
