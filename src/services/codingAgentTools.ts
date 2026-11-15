/**
 * Runs the shared chat tools for Claude Code, GitHub Copilot, and OpenAI Codex.
 * Definitions come from codingAgentToolCatalog. Handlers are the same closures
 * in-app chat calls. Writes run only after the approval gate grants those arguments.
 */
import { chatToolProvenance } from '../domain/chatToolResults'
import { executeChatTool } from './chatToolRun'
import type { WorkspaceQueryTools } from '../domain/workspaceQueryTools'

export { codingAgentChatToolCatalog, codingAgentChatToolNames, ollamaChatToolInstructions,  } from '../domain/codingAgentToolCatalog'

/** Query tools the renderer already holds. Browser history is optional: a
 *  bridge without it answers that the tool is unavailable on this device. */
export type CodingAgentQueryTools = {
  queryDayTool: WorkspaceQueryTools['queryDayTool']
  queryTaskTool: WorkspaceQueryTools['queryTaskTool']
  queryNoteTool: WorkspaceQueryTools['queryNoteTool']
  queryPersonTool: WorkspaceQueryTools['queryPersonTool']
  queryProjectTool: WorkspaceQueryTools['queryProjectTool']
  queryTranscriptTool: WorkspaceQueryTools['queryTranscriptTool']
  queryChatTool: WorkspaceQueryTools['queryChatTool']
  queryBrowserHistoryTool?: WorkspaceQueryTools['queryBrowserHistoryTool']
  browserHistoryConsentGranted?: boolean
}

const browserHistoryUnavailable: WorkspaceQueryTools['queryBrowserHistoryTool'] = () => Promise.resolve({
  ok: false as const,
  available: false,
  error: 'Browser history is not available on this device.',
  reason: 'Browser history is not available on this device.',
  items: [],
  provenance: chatToolProvenance('query_browser_history'),
})

function asWorkspace(tools: CodingAgentQueryTools): WorkspaceQueryTools {
  return {
    queryDayTool: tools.queryDayTool,
    queryTaskTool: tools.queryTaskTool,
    queryNoteTool: tools.queryNoteTool,
    queryPersonTool: tools.queryPersonTool,
    queryProjectTool: tools.queryProjectTool,
    queryTranscriptTool: tools.queryTranscriptTool,
    queryChatTool: tools.queryChatTool,
    queryBrowserHistoryTool: tools.queryBrowserHistoryTool ?? browserHistoryUnavailable,
    browserHistoryConsentGranted: tools.browserHistoryConsentGranted === true,
  }
}

function toolInput(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
}

/** Runs one chat tool, including a direct browser-history call when it is offered. Unknown names throw.
 *  `signal` is the coding-agent run. Once it has fired, the tool does not run and a write does not save. */
export async function runCodingAgentChatTool(tools: CodingAgentQueryTools, name: string, input: unknown, approvalId?: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error('The tool was cancelled.')
  return JSON.stringify(await executeChatTool(asWorkspace(tools), name, toolInput(input), approvalId, signal) ?? null)
}
