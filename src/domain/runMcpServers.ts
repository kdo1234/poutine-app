/**
 * "MCP servers for Poutine runs": the exact MCP server list every GitHub
 * Copilot and OpenAI Codex run that Poutine starts gets. It lives in
 * device-local app settings, never in the vault. The default is Poutine's
 * own chat-tools server. The user's own MCP servers (from the CLI's config)
 * are switched off by name for the run (electron/runMcpServerList.ts).
 *
 * Main owns writes: a renderer settings patch that names this key is refused,
 * and `coding-agent:set-mcp-servers` asks for a native confirmation before a
 * server is added, changed or trusted (SEC-1).
 */
import { iosPlainHttpProblem } from './baseUrl'
import { registerSettingParser } from './settings/settingRegistries'
import { markdownTextLines } from './markdownLineEndings'

export const runMcpServersSettingsKey = 'codingAgentMcpServers'

/** The name Poutine's own chat-tools server has in every run. */
export const poutineRunMcpServerName = 'poutine'

export type RunMcpServer =
  | { kind: 'poutine'; name: typeof poutineRunMcpServerName }
  | { kind: 'command'; name: string; command: string; args: string[]; trusted: boolean }
  | { kind: 'url'; name: string; url: string; trusted: boolean }

export type AddedRunMcpServer = Exclude<RunMcpServer, { kind: 'poutine' }>

export const defaultRunMcpServers: readonly RunMcpServer[] = [{ kind: 'poutine', name: poutineRunMcpServerName }]

/** Codex reads a server name as a bare TOML key, Copilot as a tool prefix: letters, digits, `_` and `-`. */
const serverNamePattern = /^[A-Za-z0-9_-]{1,64}$/u
const hasControlCharacter = (text: string) => [...text].some((character) => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f)

export function isRunMcpServerName(name: string): boolean {
  return serverNamePattern.test(name)
}

/** Why one entry is not a valid server, or null when it is. */
function runMcpServerProblem(server: RunMcpServer): string | null {
  if (server.kind === 'poutine') return server.name === poutineRunMcpServerName ? null : `Poutine's chat tools are always named ${String(poutineRunMcpServerName)}.`
  if (!isRunMcpServerName(server.name)) return 'A server name uses only letters, digits, - and _ (at most 64).'
  if (server.name === poutineRunMcpServerName) return `The name ${poutineRunMcpServerName} is kept for Poutine's chat tools.`
  if (server.kind === 'command') {
    if (!server.command.trim()) return `${server.name} needs a command.`
    if ([server.command, ...server.args].some(hasControlCharacter)) return `${server.name} has a control character in its command.`
    return null
  }
  let url: URL
  try {
    url = new URL(server.url)
  } catch {
    return `${server.name} needs an http or https address.`
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return `${server.name} needs an http or https address.`
  if (url.username || url.password) return `${server.name}'s address must not carry a user name or password.`
  const plainHttp = iosPlainHttpProblem(url)
  return plainHttp ? `${server.name}: ${plainHttp}` : null
}

/** Why a whole list is not valid (an entry, or a name used twice), or null. */
function runMcpServersProblem(servers: readonly RunMcpServer[]): string | null {
  const seen = new Set<string>()
  for (const server of servers) {
    const problem = runMcpServerProblem(server)
    if (problem) return problem
    if (seen.has(server.name)) return `Two servers are named ${server.name}.`
    seen.add(server.name)
  }
  return null
}

function parseEntry(value: unknown): RunMcpServer | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entry = value as Record<string, unknown>
  const trusted = entry.trusted === true
  if (entry.kind === 'poutine') return { kind: 'poutine', name: poutineRunMcpServerName }
  if (typeof entry.name !== 'string') return null
  if (entry.kind === 'command' && typeof entry.command === 'string') {
    const args = Array.isArray(entry.args) && entry.args.every((arg) => typeof arg === 'string') ? (entry.args) : null
    return args ? { kind: 'command', name: entry.name, command: entry.command, args, trusted } : null
  }
  if (entry.kind === 'url' && typeof entry.url === 'string') return { kind: 'url', name: entry.name, url: entry.url, trusted }
  return null
}

/** Parses a candidate list strictly: any unreadable or invalid entry makes the whole list invalid. */
export function parseRunMcpServers(value: unknown): { ok: true; servers: RunMcpServer[] } | { ok: false; reason: string } {
  if (!Array.isArray(value)) return { ok: false, reason: 'The MCP server list is not a list.' }
  const servers: RunMcpServer[] = []
  for (const item of value) {
    const server = parseEntry(item)
    if (!server) return { ok: false, reason: 'An MCP server entry could not be read.' }
    servers.push(server)
  }
  const problem = runMcpServersProblem(servers)
  return problem ? { ok: false, reason: problem } : { ok: true, servers }
}

/** The list from app settings. Unset means the default; a stored list that does not parse refuses the run. */
export function runMcpServersFromSettings(settings: Record<string, unknown> | null | undefined): { ok: true; servers: RunMcpServer[] } | { ok: false; reason: string } {
  const stored = settings?.[runMcpServersSettingsKey]
  if (stored === undefined) return { ok: true, servers: [...defaultRunMcpServers] }
  const parsed = parseRunMcpServers(stored)
  return parsed.ok ? parsed : { ok: false, reason: `MCP servers for Poutine runs: ${parsed.reason} Fix the list in Settings.` }
}

/** The servers in `next` that are new, changed, or newly trusted compared with `current`: each needs the user's confirmation. */
export function runMcpServersNeedingConfirmation(current: readonly RunMcpServer[], next: readonly RunMcpServer[]): AddedRunMcpServer[] {
  const before = new Map(current.map((server) => [server.name, server]))
  return next.filter((server): server is AddedRunMcpServer => {
    if (server.kind === 'poutine') return false
    const old = before.get(server.name)
    if (!old || old.kind !== server.kind) return true
    if (server.trusted && !(old).trusted) return true
    if (server.kind === 'command' && old.kind === 'command') return old.command !== server.command || old.args.join('\u0000') !== server.args.join('\u0000')
    return server.kind === 'url' && old.kind === 'url' && old.url !== server.url
  })
}

/** One line naming what a server starts or reaches, for the confirmation and the settings list. */
export function runMcpServerSummary(server: RunMcpServer): string {
  if (server.kind === 'poutine') return "Poutine's chat tools"
  if (server.kind === 'url') return server.url
  return [server.command, ...server.args].join(' ')
}

/** The list with `server` in place of the one of the same name, or added at the end. */
export function withRunMcpServer(servers: readonly RunMcpServer[], server: RunMcpServer): RunMcpServer[] {
  return servers.some((entry) => entry.name === server.name)
    ? servers.map((entry) => (entry.name === server.name ? server : entry))
    : [...servers, server]
}

export function withoutRunMcpServer(servers: readonly RunMcpServer[], name: string): RunMcpServer[] {
  return servers.filter((entry) => entry.name !== name)
}

/** Poutine's chat tools on (first in the list) or off. */
export function withPoutineRunMcpServer(servers: readonly RunMcpServer[], on: boolean): RunMcpServer[] {
  const rest = withoutRunMcpServer(servers, poutineRunMcpServerName)
  return on ? [...defaultRunMcpServers, ...rest] : rest
}

export type RunMcpServerDraft = { name: string; kind: 'command' | 'url'; command: string; args: string; url: string; trusted: boolean }

export const emptyRunMcpServerDraft: RunMcpServerDraft = { name: '', kind: 'command', command: '', args: '', url: '', trusted: false }

/** A draft from the add form as a server (arguments one per line), or why it is not one. */
export function runMcpServerFromDraft(draft: RunMcpServerDraft): { ok: true; server: AddedRunMcpServer } | { ok: false; reason: string } {
  const name = draft.name.trim()
  const server: AddedRunMcpServer = draft.kind === 'url'
    ? { kind: 'url', name, url: draft.url.trim(), trusted: draft.trusted }
    : { kind: 'command', name, command: draft.command.trim(), args: markdownTextLines(draft.args).map((arg) => arg.trim()).filter(Boolean), trusted: draft.trusted }
  const problem = runMcpServerProblem(server)
  return problem ? { ok: false, reason: problem } : { ok: true, server }
}

/** Which credentials an address server has saved in main: header names, never values (electron/runMcpServerCredentials.ts). */
export type RunMcpServerCredentialStatus = { headerNames: string[]; signedIn: boolean }
export type RunMcpCredentialFailureReason =
  | 'bad-header-name'
  | 'reserved-header'
  | 'header-needs-value'
  | 'header-value-invalid'
  | 'too-many-headers'
  | 'sign-in-failed'
  | 'credential-failed'
  | 'not-url-server'
  | 'needs-https'
export type RunMcpServerCredentialResult =
  | { ok: true; status: RunMcpServerCredentialStatus }
  | { ok: false; reason: RunMcpCredentialFailureReason; name?: string }

/** The sentence Settings shows for a closed MCP credential failure. */
export function runMcpCredentialFailureMessage(failure: { reason: RunMcpCredentialFailureReason; name?: string }): string {
  const name = failure.name ?? 'The server'
  const header = failure.name ?? 'The header'
  switch (failure.reason) {
    case 'bad-header-name': return 'A header name is one word, such as Authorization or X-Api-Key.'
    case 'reserved-header': return `Poutine sets ${header} itself.`
    case 'header-needs-value': return `${header} needs a value.`
    case 'header-value-invalid': return `${header}'s value must be one line of at most ${maxHeaderValueLength} characters.`
    case 'too-many-headers': return `A server has at most ${maxRunMcpHeaders} headers.`
    case 'sign-in-failed': return `The sign-in to ${name} failed.`
    case 'credential-failed': return 'The credential could not be saved.'
    case 'not-url-server': return 'Only an address server in the list has headers or a sign-in.'
    case 'needs-https': return `${name} needs an https address before Poutine sends it a credential.`
  }
}

/** What a saved header of an address server may not set: the transport's own headers. */
const reservedHeaderNames = new Set(['accept', 'connection', 'content-length', 'content-type', 'host', 'mcp-protocol-version', 'mcp-session-id', 'transfer-encoding'])
const headerNamePattern = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/u
export const maxRunMcpHeaders = 16
const maxHeaderValueLength = 8192

/** Why `name: value` cannot be a saved request header of an address server, or null when it can. */
export function runMcpHeaderProblem(name: string, value: string): 'bad-header-name' | 'reserved-header' | 'header-needs-value' | 'header-value-invalid' | null {
  if (!headerNamePattern.test(name)) return 'bad-header-name'
  if (reservedHeaderNames.has(name.toLowerCase())) return 'reserved-header'
  if (!value.trim()) return 'header-needs-value'
  if (value.length > maxHeaderValueLength || hasControlCharacter(value)) return 'header-value-invalid'
  return null
}

declare module './settings/settingTypes' {
  interface CustomSettingValues {
    codingAgentMcpServers: ReturnType<typeof runMcpServersFromSettings>
  }
}

registerSettingParser('codingAgentMcpServers', (raw) => runMcpServersFromSettings(raw === undefined ? {} : { [runMcpServersSettingsKey]: raw }))
