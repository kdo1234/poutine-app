/**
 * Coding-agent driver descriptor (R23). Claude Code, GitHub Copilot and OpenAI
 * Codex share this record: labels, which hosts may run them, and the sandbox
 * each one has. The sandbox is a capability of the driver, not a Darwin check.
 * Which hosts may run each one is the harness registry, not a second table.
 * Mac runs all three, and Claude Code only inside Seatbelt. Windows runs all
 * three without an OS sandbox. Linux runs all three, and Claude Code only
 * inside bubblewrap. Those branches are unit-tested with a simulated platform.
 *
 * Sessions are never resumed (AI7, folded here): every turn sends the system
 * text and the whole conversation. There is no last-message resume and no
 * context-update shim. Attachments are not copied into the prompt (D10); the
 * MCP tools that read them are item 103.
 */
import type { ChatMessage } from './types'
import { harnessRegistry, type DesktopHost, type HarnessSandbox } from './harnessRegistry'

export type CodingAgentId = 'claude-code' | 'copilot' | 'codex'
export type CodingAgentHost = 'mac' | 'windows' | 'linux' | 'other'

/** The one registry's coding-agent row. A missing desktop host or sandbox is a broken descriptor. */
function codingAgentRow(id: CodingAgentId): {
  label: string
  sandbox: HarnessSandbox
  desktopHosts: readonly DesktopHost[]
} {
  const descriptor = harnessRegistry[id]
  if (descriptor.dispatch !== 'coding-agent' || !descriptor.desktopHosts || !descriptor.sandbox) {
    throw new Error(`${id} is not a coding agent in the harness registry`)
  }
  return { label: descriptor.label, sandbox: descriptor.sandbox, desktopHosts: descriptor.desktopHosts }
}

export function isCodingAgentId(value: string): value is CodingAgentId {
  return value === 'claude-code' || value === 'copilot' || value === 'codex'
}

export function codingAgentLabel(id: CodingAgentId): string {
  return codingAgentRow(id).label
}

/** `darwin`, `win32`, and `linux` are the hosts with a branch. Anything else is `other`. */
export function codingAgentHostFromPlatform(platform: string): CodingAgentHost {
  if (platform === 'darwin') return 'mac'
  if (platform === 'win32') return 'windows'
  if (platform === 'linux') return 'linux'
  return 'other'
}

/** The Claude Code CLI sentence. The binary is the pinned SDK package, not a PATH lookup. */
export const claudeCodeNotInstalledMessage = 'The Claude Code CLI is not installed. Install it from https://claude.com/claude-code and try again.'

export const claudeSandboxMessage = 'Claude Code runs only inside the macOS sandbox.'

export const linuxBubblewrapMessage = 'Claude Code runs only inside bubblewrap.'

export function codingAgentNotInstalledMessage(id: CodingAgentId): string {
  if (id === 'claude-code') return claudeCodeNotInstalledMessage
  return `The ${codingAgentLabel(id)} CLI is not installed.`
}

export function codingAgentSignedOutMessage(id: CodingAgentId): string {
  return `${codingAgentLabel(id)} is not signed in. Sign in under Settings → Coding agents and try again.`
}

export function codingAgentUnavailableMessage(id: CodingAgentId, host: CodingAgentHost): string {
  if (host === 'other') return `${codingAgentLabel(id)} is only available in the Mac desktop app.`
  return `${codingAgentLabel(id)} is not available on this device.`
}

export type CodingAgentReadinessInput = {
  host: CodingAgentHost
  /** False when the pinned SDK binary is missing. Omitted means present. */
  installed?: boolean
  /** False when an SDK probe says signed out. Null or omitted means unknown and does not block. */
  signedIn?: boolean | null
  /** Claude Code only: the macOS sandbox opener, or bubblewrap on Linux, is present. Other drivers ignore it. */
  sandboxReady?: boolean
}

export type CodingAgentReadiness =
  | { state: 'ready' }
  | { state: 'unavailable' | 'not-installed' | 'signed-out' | 'unsandboxed'; message: string }

/**
 * Whether a run may start. Order: this host, then the pinned CLI, then a known
 * signed-out probe, then Claude Code's sandbox. An unknown sign-in does not block.
 * Main's probe (electron/codingAgentSignIn.ts) says signed out for Claude Code with
 * no saved token and no environment login, and for Codex when `codex login status`
 * says so. Copilot's drive asks the SDK's `getAuthStatus` on the client it starts.
 */
export function codingAgentReadiness(id: CodingAgentId, input: CodingAgentReadinessInput): CodingAgentReadiness {
  const harness = codingAgentRow(id)
  if (!harness.desktopHosts.includes(input.host as DesktopHost)) {
    return { state: 'unavailable', message: codingAgentUnavailableMessage(id, input.host) }
  }
  if (input.installed === false) return { state: 'not-installed', message: codingAgentNotInstalledMessage(id) }
  if (input.signedIn === false) return { state: 'signed-out', message: codingAgentSignedOutMessage(id) }
  if (input.host === 'mac' && harness.sandbox === 'seatbelt' && input.sandboxReady === false) {
    return { state: 'unsandboxed', message: claudeSandboxMessage }
  }
  if (input.host === 'linux' && id === 'claude-code' && input.sandboxReady === false) {
    return { state: 'unsandboxed', message: linuxBubblewrapMessage }
  }
  return { state: 'ready' }
}

/**
 * Seatbelt drivers on the Mac refuse to spawn without the sandbox handle.
 * Claude Code on Linux refuses without bubblewrap. Windows runs the same
 * driver with no OS sandbox. Other drivers do not use the handle.
 */
export function codingAgentSandboxRefusal(id: CodingAgentId, sandboxOpen: boolean, host: CodingAgentHost = 'mac'): string | null {
  if (host === 'linux') return id === 'claude-code' && !sandboxOpen ? linuxBubblewrapMessage : null
  if (host !== 'mac') return null
  if (codingAgentRow(id).sandbox === 'seatbelt' && !sandboxOpen) return claudeSandboxMessage
  return null
}

/** Divider note when a /model switch lands on a coding agent: the previous session is dropped because none is resumed. */
export function codingAgentSessionDropNote(label: string): string {
  return `(new ${label} session)`
}

function fileAttachments(message: ChatMessage) {
  if (message.role !== 'user') return []
  return (message.attachments ?? []).filter((file) => !file.sourceChip)
}

function attachedLine(message: ChatMessage): string {
  const files = fileAttachments(message)
  if (files.length === 0) return ''
  return `Attached: ${files.map((file) => `${file.name} (${file.sourceId})`).join(', ')}. Use list_message_sources and read_source to read them.`
}

function sourceChipText(message: ChatMessage): string {
  if (message.role !== 'user') return ''
  return (message.attachments ?? []).map((file) => file.sourceChip?.prompt ?? '').filter(Boolean).join('\n\n')
}

/**
 * One turn's prompt. System text, then the whole dialogue. A follow-up is not
 * the last user message alone. A file attachment's bytes, text and paths are never
 * sent: a user message names its files and their ids on an "Attached:" line, and
 * the agent reads one with the `read_source` tool. A source chip has no file
 * to read, so its stored prompt is included instead.
 */
export function codingAgentPrompt(messages: readonly ChatMessage[]): string {
  const system = messages.filter((message) => message.role === 'system').map((message) => message.content.trim()).filter(Boolean)
  const turns = messages.filter((message) => message.role !== 'system')
  const content = (message: ChatMessage) => [message.content, sourceChipText(message), attachedLine(message)].filter(Boolean).join('\n')
  const dialogue = turns.length <= 1
    ? turns.map(content)
    : turns.map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${content(message)}`)
  return [...system, ...dialogue].filter(Boolean).join('\n\n')
}
