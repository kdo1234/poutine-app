/** The input a workspace query tool accepts: a bare string or a record of options. */
export type WorkspaceToolInput = string | Record<string, unknown>

/** One read tool. Callers that only dispatch it treat the result as unknown. */
type WorkspaceQueryTool = (input: WorkspaceToolInput) => Promise<unknown>

/**
 * The read-only workspace query tools (AI chat, Anthropic, the sandbox bridge, the coding agents).
 * The implementation is src/app/workspaceQueryTools.ts, because it reads app read-model rows.
 * Services keep this structural type and do not import that module.
 */
export type WorkspaceQueryTools = {
  queryDayTool: WorkspaceQueryTool
  queryTaskTool: WorkspaceQueryTool
  queryNoteTool: WorkspaceQueryTool
  queryPersonTool: WorkspaceQueryTool
  queryProjectTool: WorkspaceQueryTool
  queryTranscriptTool: WorkspaceQueryTool
  queryChatTool: WorkspaceQueryTool
  queryBrowserHistoryTool: WorkspaceQueryTool
  browserHistoryConsentGranted: boolean
}
