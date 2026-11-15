/**
 * Tools offered to Claude Code, GitHub Copilot, and OpenAI Codex.
 * Definitions live in chatToolDefinitions. This list is the subset whose
 * handlers already run (`offered`). Writes stay on this list and run only
 * after the approval gate grants those exact arguments.
 */
import { offeredChatTools, type ChatToolAnnotations, type JsonSchema } from './chatToolDefinitions'

export type CodingAgentMcpTool = {
  name: string
  description: string
  inputSchema: JsonSchema
  outputSchema?: JsonSchema
  annotations?: ChatToolAnnotations
}

/** Names, descriptions, schemas, and annotations for tools that have handlers.
 *  `query_browser_history` stays in the catalog and is omitted here until consent is on. */
export function codingAgentChatToolCatalog(options?: { includeBrowserHistory?: boolean }): CodingAgentMcpTool[] {
  return offeredChatTools()
    .filter((tool) => options?.includeBrowserHistory === true || tool.name !== 'query_browser_history')
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      annotations: tool.annotations,
    }))
}

export function codingAgentChatToolNames(options?: { includeBrowserHistory?: boolean }): string[] {
  return codingAgentChatToolCatalog(options).map((tool) => tool.name)
}

/** System text for Ollama, which still reads this paragraph. The tool lines
 *  are the catalog that provider can call. Writes wait for the approval dialog. */
export function ollamaChatToolInstructions(options?: { includeBrowserHistory?: boolean }): string {
  const catalog = codingAgentChatToolCatalog(options)
  const writes = catalog.filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name)
  const writeLine = writes.length > 0
    ? `Writes (${writes.join(', ')}) wait for the approval dialog. Do not claim a write succeeded unless the tool result says so.`
    : 'Do not claim a write succeeded unless the tool result says so.'
  return [
    'Poutine local workspace tools are available to you as local context.',
    'Slash commands /task, /note, /person, and /project open a draft in the editor. They do not write until the draft is saved.',
    'Local UI slash-command tools: /search, /model, /context. Use /context person:<person> project:<project> task:<task> note:<note> transcript:<transcript> paper:<paper> source:<source> chat:<chat> to set chat context.',
    'To request one local tool action, put exactly one slash command inside <poutine_execute_command>...</poutine_execute_command>. Do not say the action succeeded unless the app response confirms it.',
    ...catalog.map((tool) => `${tool.name}: ${tool.description}`),
    writeLine,
  ].join('\n')
}
