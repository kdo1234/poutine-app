/**
 * Workspace chat tools as Anthropic Messages API tool definitions.
 * The names and schemas come from the shared catalog. The same handlers
 * serve Anthropic, the other model providers, and the coding agents.
 * Writes run only after the approval gate grants those exact arguments.
 */
import type { AnthropicToolDefinition } from './ai'
import { executeChatTool } from './chatToolRun'
import { codingAgentChatToolCatalog } from '../domain/codingAgentToolCatalog'
import type { WorkspaceQueryTools } from '../domain/workspaceQueryTools'

/** `chatId`: the asking chat, so a write's approval is drawn in that chat's panel. */
export function anthropicWorkspaceTools(queryTools: WorkspaceQueryTools, chatId?: string): AnthropicToolDefinition[] {
  const includeBrowserHistory = queryTools.browserHistoryConsentGranted === true
  return codingAgentChatToolCatalog({ includeBrowserHistory }).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    run: async (input, signal) => JSON.stringify(await executeChatTool(queryTools, tool.name, input, undefined, signal, chatId ? { chatId } : undefined) ?? null),
  }))
}
