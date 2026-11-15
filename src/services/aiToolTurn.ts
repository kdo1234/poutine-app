/**
 * One model turn with NATIVE tool calling, for agent loops that run
 * elsewhere (the sandboxed Python sidecar's pydantic-ai loop). The model's
 * tool calls are returned, never executed here, and tool_use / tool_result
 * pairing is preserved in the history each provider receives.
 *
 * Pure request/response mapping; the transport lives in ai.ts
 * (runModelToolTurn), which lazy-loads this module.
 */
import { base64OfDataUrl } from './attachmentParts'
import type { SandboxRunModelMessage, SandboxRunModelResult, SandboxRunModelToolCall, SandboxRunModelToolDefinition } from './sandboxAgentProtocol'

/** A turn's message; a user message may carry image data URLs (attachments slice B, F4). */
export type ToolTurnMessage = SandboxRunModelMessage & { images?: readonly string[] }

export type ToolTurnRequest = {
  messages: ToolTurnMessage[]
  tools: SandboxRunModelToolDefinition[]
}

export type ToolTurnResult = SandboxRunModelResult & { stopReason?: string }

function systemText(messages: SandboxRunModelMessage[]): string {
  return messages.filter((message) => message.role === 'system').map((message) => message.content.trim()).filter(Boolean).join('\n\n')
}

function parseArguments(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== 'string' || !value.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    // best-effort: tool text that is not a JSON object reads as empty
    return {}
  }
}

// --- Anthropic Messages API ---------------------------------------------------

type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

function anthropicImage(url: string): AnthropicBlock[] {
  const match = /^data:([^;,]+);base64,(.*)$/su.exec(url)
  return match ? [{ type: 'image', source: { type: 'base64', media_type: match[1] ?? '', data: match[2] ?? '' } }] : []
}

export function anthropicToolTurnBody(model: string, request: ToolTurnRequest, maxTokens: number) {
  const messages: Array<{ role: 'user' | 'assistant'; content: AnthropicBlock[] }> = []
  const push = (role: 'user' | 'assistant', blocks: AnthropicBlock[]) => {
    if (!blocks.length) return
    const last = messages.at(-1)
    // Anthropic requires alternating roles: consecutive tool results (and a
    // user message right after them) share one user turn.
    if (last?.role === role) last.content.push(...blocks)
    else messages.push({ role, content: blocks })
  }
  for (const message of request.messages) {
    if (message.role === 'system') continue
    if (message.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: message.toolCallId ?? '', content: message.content }])
      continue
    }
    const blocks: AnthropicBlock[] = message.content ? [{ type: 'text', text: message.content }] : []
    if (message.role === 'user') blocks.push(...(message.images ?? []).flatMap(anthropicImage))
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input })
    }
    push(message.role, blocks)
  }
  const system = systemText(request.messages)
  return {
    model,
    max_tokens: maxTokens,
    stream: false,
    ...(system ? { system } : {}),
    messages,
    ...(request.tools.length
      ? { tools: request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })) }
      : {}),
  }
}

type AnthropicTurnJson = {
  content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: unknown }>
  stop_reason?: string
  usage?: { input_tokens?: number; output_tokens?: number }
}

export function parseAnthropicToolTurn(json: AnthropicTurnJson): ToolTurnResult {
  const blocks = json.content ?? []
  return {
    text: blocks.filter((block) => block.type === 'text' && block.text).map((block) => block.text).join(''),
    toolCalls: blocks
      .filter((block) => block.type === 'tool_use' && block.name)
      .map((block, index) => ({ id: block.id || `toolu_${index + 1}`, name: block.name as string, input: parseArguments(block.input) })),
    usage: { inputTokens: json.usage?.input_tokens ?? 0, outputTokens: json.usage?.output_tokens ?? 0 },
    ...(json.stop_reason ? { stopReason: json.stop_reason } : {}),
  }
}

// --- OpenAI-compatible chat completions (OpenAI, an OpenAI-compatible endpoint, Azure, mlx_lm) ------

function functionTools(tools: SandboxRunModelToolDefinition[]) {
  return tools.map((tool) => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }))
}

export function openAiToolTurnBody(model: string, request: ToolTurnRequest) {
  const messages = request.messages.map((message) => {
    if (message.role === 'tool') return { role: 'tool' as const, tool_call_id: message.toolCallId ?? '', content: message.content }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant' as const,
        content: message.content,
        tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: JSON.stringify(call.input) } })),
      }
    }
    if (message.role === 'user' && message.images?.length) {
      return { role: 'user' as const, content: [{ type: 'text' as const, text: message.content }, ...message.images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))] }
    }
    return { role: message.role, content: message.content }
  })
  return { model, messages, ...(request.tools.length ? { tools: functionTools(request.tools) } : {}) }
}

type OpenAiTurnJson = {
  choices?: Array<{
    message?: { content?: string | null; tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: unknown } }> }
    finish_reason?: string
  }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

export function parseOpenAiToolTurn(json: OpenAiTurnJson): ToolTurnResult {
  const choice = json.choices?.[0]
  const toolCalls: SandboxRunModelToolCall[] = (choice?.message?.tool_calls ?? [])
    .filter((call) => call.function?.name)
    .map((call, index) => ({ id: call.id || `call_${index + 1}`, name: call.function?.name as string, input: parseArguments(call.function?.arguments) }))
  return {
    text: choice?.message?.content ?? '',
    toolCalls,
    usage: { inputTokens: json.usage?.prompt_tokens ?? 0, outputTokens: json.usage?.completion_tokens ?? 0 },
    ...(choice?.finish_reason ? { stopReason: choice.finish_reason } : {}),
  }
}

// --- Ollama /api/chat ------------------------------------------------------------

export function ollamaToolTurnBody(model: string, request: ToolTurnRequest) {
  const messages = request.messages.map((message) => {
    if (message.role === 'tool') return { role: 'tool' as const, content: message.content, ...(message.toolName ? { tool_name: message.toolName } : {}) }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant' as const,
        content: message.content,
        tool_calls: message.toolCalls.map((call) => ({ function: { name: call.name, arguments: call.input } })),
      }
    }
    if (message.role === 'user' && message.images?.length) return { role: 'user' as const, content: message.content, images: message.images.map(base64OfDataUrl) }
    return { role: message.role, content: message.content }
  })
  return { model, stream: false, messages, ...(request.tools.length ? { tools: functionTools(request.tools) } : {}) }
}

type OllamaTurnJson = {
  message?: { content?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> }
  prompt_eval_count?: number
  eval_count?: number
  done_reason?: string
}

export function parseOllamaToolTurn(json: OllamaTurnJson): ToolTurnResult {
  return {
    text: json.message?.content ?? '',
    toolCalls: (json.message?.tool_calls ?? [])
      .filter((call) => call.function?.name)
      .map((call, index) => ({ id: `ollama_call_${index + 1}`, name: call.function?.name as string, input: parseArguments(call.function?.arguments) })),
    usage: { inputTokens: json.prompt_eval_count ?? 0, outputTokens: json.eval_count ?? 0 },
    ...(json.done_reason ? { stopReason: json.done_reason } : {}),
  }
}
