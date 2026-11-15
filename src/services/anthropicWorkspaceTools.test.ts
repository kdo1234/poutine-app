import { describe, expect, it } from 'vitest'
import type { WorkspaceQueryTools } from '../domain/workspaceQueryTools'
import { anthropicWorkspaceTools } from './anthropicWorkspaceTools'

const tools = {
  queryDayTool: async () => null,
  queryTaskTool: async () => null,
  queryNoteTool: async () => null,
  queryPersonTool: async () => null,
  queryProjectTool: async () => null,
  queryTranscriptTool: async () => null,
  queryChatTool: async () => null,
  queryBrowserHistoryTool: async () => null,
  browserHistoryConsentGranted: false,
} satisfies WorkspaceQueryTools

describe('anthropic workspace tools', () => {
  it('offers browser history only after consent', () => {
    expect(anthropicWorkspaceTools(tools).map((tool) => tool.name)).not.toContain('query_browser_history')
    expect(anthropicWorkspaceTools({ ...tools, browserHistoryConsentGranted: true }).map((tool) => tool.name)).toContain('query_browser_history')
  })
})
