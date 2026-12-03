import type { ModelConfig, ProviderKind } from './types'

/**
 * One descriptor per harness. Dispatch, the picker label, capabilities and
 * which desktop hosts may spawn it live here, so a second table cannot
 * disagree. A `Record` over every provider, so adding a provider to
 * `ProviderKind` fails the type check until it is described here.
 *
 * `platforms` is where the product offers the harness (the Mac app and, for
 * some, iOS). `desktopHosts` is which desktop OS may spawn a coding agent.
 * Windows may run Claude Code, Copilot, and Codex without an OS sandbox.
 * Mac still runs Claude Code inside Seatbelt. Linux runs the same three;
 * Claude Code's OS confine there is bubblewrap, checked by the Linux host,
 * while this registry sandbox stays `seatbelt`. iOS is never a desktop host.
 */
type HarnessDispatch = 'local-runtime' | 'direct-provider' | 'coding-agent' | 'sandbox-agent'
export type DesktopHost = 'mac' | 'windows' | 'linux'
export type HarnessSandbox = 'seatbelt' | 'codex-native' | 'none'

export type HarnessDescriptor = {
  /** The one user-facing name. Stored ids (`anthropic`, `openaiCompatible`) are not labels. */
  label: string
  /** The name where a model is picked or credited (model pill, picker rows, reply footer): "Claude" for Claude Code.
   *  Settings and messages keep `label`, the product's full name. */
  shortLabel?: string
  /** `remote` ones are the configured API/CLI models the picker lists beside the local Ollama and MLX ones. */
  locality: 'local' | 'remote'
  /** Where it is offered. A phone runs Ollama only through a paired Mac, and MLX on device. */
  platforms: readonly ('mac' | 'ios')[]
  /** Desktop OS hosts that may spawn this harness. Coding agents only. */
  desktopHosts?: readonly DesktopHost[]
  /** A saved selection keeps the saved model id (Ollama and MLX resolve their ids against the device). */
  persisted: boolean
  /** A coding agent: offered in chat only, never as a background feature's model (T6). */
  chatOnly: boolean
  /** The harness's one model id, where the harness is the product (the SDK picks the account's model). */
  staticModel?: string
  /** How a desktop call reaches it. Coding agents and the sandbox agent are not a direct provider request. */
  dispatch: HarnessDispatch
  /** Coding agents: the sandbox is a capability of the driver, not a Darwin check. */
  sandbox?: HarnessSandbox
  resumesSession?: false
  toolChannel?: 'mcp'
  /**
   * What the harness takes as input (attachments slice B). `image`: `native` sends an attached
   * image as an image part; `none` sends the text Apple Vision reads from it (D11); `per-model`
   * asks the server per model (Ollama's `/api/show` lists `vision`); `tool` is a coding agent,
   * which reads attachments only through Poutine's `read_source` MCP tool.
   */
  capabilities: { input: { image: 'native' | 'none' | 'per-model' | 'tool' } }
}

const nativeImages = { input: { image: 'native' } } as const
const textOnly = { input: { image: 'none' } } as const
const agentTools = { input: { image: 'tool' } } as const

const everywhere = ['mac', 'ios'] as const
const macOnly = ['mac'] as const

function codingAgent(entry: {
  label: string
  shortLabel: string
  staticModel: string
  desktopHosts: readonly DesktopHost[]
  sandbox: HarnessSandbox
}): HarnessDescriptor {
  return {
    label: entry.label,
    shortLabel: entry.shortLabel,
    locality: 'remote',
    platforms: macOnly,
    desktopHosts: entry.desktopHosts,
    persisted: true,
    chatOnly: true,
    staticModel: entry.staticModel,
    dispatch: 'coding-agent',
    sandbox: entry.sandbox,
    resumesSession: false,
    toolChannel: 'mcp',
    capabilities: agentTools,
  }
}

export const harnessRegistry: Readonly<Record<ProviderKind, HarnessDescriptor>> = {
  ollama: { label: 'Ollama', locality: 'local', platforms: everywhere, persisted: false, chatOnly: false, dispatch: 'local-runtime', capabilities: { input: { image: 'per-model' } } },
  mlx: { label: 'MLX', locality: 'local', platforms: everywhere, persisted: false, chatOnly: false, dispatch: 'local-runtime', capabilities: textOnly },
  anthropic: { label: 'Anthropic', locality: 'remote', platforms: everywhere, persisted: true, chatOnly: false, dispatch: 'direct-provider', capabilities: nativeImages },
  openai: { label: 'OpenAI', locality: 'remote', platforms: everywhere, persisted: true, chatOnly: false, dispatch: 'direct-provider', capabilities: nativeImages },
  // An OpenAI-compatible server says nothing about its models' input: assumed text only (said in the note).
  openaiCompatible: { label: 'OpenAI-compatible', locality: 'remote', platforms: everywhere, persisted: true, chatOnly: false, dispatch: 'direct-provider', capabilities: textOnly },
  azure: { label: 'Azure OpenAI', locality: 'remote', platforms: everywhere, persisted: true, chatOnly: false, dispatch: 'direct-provider', capabilities: nativeImages },
  // Coding agents: the main process drives the official SDKs with the vault as cwd.
  'claude-code': codingAgent({ label: 'Claude Code', shortLabel: 'Claude', staticModel: 'claude-code', desktopHosts: ['mac', 'windows', 'linux'], sandbox: 'seatbelt' }),
  copilot: codingAgent({ label: 'GitHub Copilot', shortLabel: 'Copilot', staticModel: 'copilot', desktopHosts: ['mac', 'windows', 'linux'], sandbox: 'none' }),
  // Codex keeps its own sandbox on every desktop host.
  codex: codingAgent({ label: 'OpenAI Codex', shortLabel: 'Codex', staticModel: 'codex', desktopHosts: ['mac', 'windows', 'linux'], sandbox: 'codex-native' }),
  // The system model Apple ships with Apple Intelligence: no download, one model, available only where the OS reports it.
  'apple-fm': { label: 'Apple Foundation Models', locality: 'local', platforms: everywhere, persisted: true, chatOnly: false, staticModel: 'apple-fm', dispatch: 'local-runtime', capabilities: textOnly },
  // The sandboxed Python agent: the main process spawns the uv-managed sidecar with a bridge-only workspace surface.
  agent: { label: 'Poutine Agent (Python)', locality: 'remote', platforms: macOnly, persisted: true, chatOnly: false, staticModel: 'poutine-agent-python', dispatch: 'sandbox-agent', capabilities: textOnly },
}

function harnessEntries(): Array<[ProviderKind, HarnessDescriptor]> {
  return Object.entries(harnessRegistry) as Array<[ProviderKind, HarnessDescriptor]>
}

export const providerLocality: Readonly<Record<ProviderKind, HarnessDescriptor['locality']>> = Object.fromEntries(
  harnessEntries().map(([id, descriptor]) => [id, descriptor.locality]),
) as Record<ProviderKind, HarnessDescriptor['locality']>

/** The one picker and usage name for a provider. Never the stored id. */
export function providerDisplayName(provider: ProviderKind): string {
  return harnessRegistry[provider].label
}

/** Whether a stored provider string names a provider this app has (a chat file with another is invalid). */
export function isProviderKind(value: unknown): value is ProviderKind {
  return typeof value === 'string' && Object.hasOwn(harnessRegistry, value)
}

/**
 * Remote providers the Mac app runs and a phone does not (the coding harnesses and the
 * Python agent). Hosted API providers stay remote: a saved key can run them here.
 */
export function isMacDesktopHarness(provider: string): boolean {
  return isProviderKind(provider) && harnessRegistry[provider].locality === 'remote' && !harnessRegistry[provider].platforms.includes('ios')
}

/** Whether a saved selection of this provider keeps its saved model id. */
export function isPersistedHarness(provider: unknown): provider is ProviderKind {
  return isProviderKind(provider) && harnessRegistry[provider].persisted
}

/** The harnesses whose model is the harness itself (coding agents, the Python agent), as model configs. */
export function harnessStaticModels(): ModelConfig[] {
  return harnessEntries().flatMap(([provider, descriptor]) => (descriptor.staticModel ? [{ provider, model: descriptor.staticModel }] : []))
}
