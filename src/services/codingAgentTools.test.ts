import { describe, expect, it } from 'vitest'
import { anthropicWorkspaceTools } from './anthropicWorkspaceTools'
import { peopleContextDescription } from '../domain/peopleContext'
import { codingAgentChatToolCatalog, codingAgentChatToolNames, ollamaChatToolInstructions, runCodingAgentChatTool, type CodingAgentQueryTools } from './codingAgentTools'
import type { WorkspaceQueryTools } from '../domain/workspaceQueryTools'

function tools(overrides: Partial<CodingAgentQueryTools> = {}): CodingAgentQueryTools {
  const empty = async () => null
  return {
    queryDayTool: empty,
    queryTaskTool: async () => ({ tasks: [{ id: 'task_a' }] }),
    queryNoteTool: empty,
    queryPersonTool: async () => ({ people: [{ id: 'person_a', name: 'Alex' }] }),
    queryProjectTool: empty,
    queryTranscriptTool: empty,
    queryChatTool: empty,
    ...overrides,
  } as CodingAgentQueryTools
}

describe('coding agent chat tools', () => {
  it('lists the same tools Anthropic chat can call', () => {
    const chat = anthropicWorkspaceTools(tools() as unknown as WorkspaceQueryTools).map((tool) => tool.name)
    expect(codingAgentChatToolNames()).toEqual(chat)
    expect(codingAgentChatToolCatalog().map((tool) => tool.name)).toEqual(chat)
    expect(chat).toEqual(expect.arrayContaining([
      'current_date', 'query_tasks', 'query_notes', 'query_people', 'query_projects',
      'query_transcripts', 'query_chats', 'query_day', 'search_vault', 'read_object',
      'create_object', 'append_note',
    ]))
    expect(chat).not.toContain('query_browser_history')
    expect(codingAgentChatToolCatalog({ includeBrowserHistory: true }).map((tool) => tool.name)).toContain('query_browser_history')
  })

  it('describes the callable catalog, including writes, and omits browser history until consent is on', () => {
    const hidden = ollamaChatToolInstructions()
    const shown = ollamaChatToolInstructions({ includeBrowserHistory: true })
    expect(hidden).toContain(peopleContextDescription)
    expect(hidden).toContain('create_object')
    expect(hidden).toContain('append_note')
    expect(hidden).toContain('Writes (')
    expect(hidden).toContain('approval dialog')
    expect(hidden).toContain('/task')
    expect(hidden).toContain('<poutine_execute_command>')
    expect(hidden).not.toContain('query_browser_history')
    expect(hidden).not.toContain('first-name')
    expect(hidden).not.toContain('Read-only query tools')
    expect(hidden).not.toContain('taskCount')
    expect(shown).toContain('query_browser_history')
    expect(shown).not.toContain('first-name')
  })

  it('returns the same JSON the chat tool returns', async () => {
    const query = tools()
    const tasks = await runCodingAgentChatTool(query, 'query_tasks', { query: 'inbox' })
    const people = await runCodingAgentChatTool(query, 'query_people', { query: 'Alex' })
    expect(JSON.parse(tasks)).toEqual({ tasks: [{ id: 'task_a' }] })
    expect(JSON.parse(people)).toEqual({ people: [{ id: 'person_a', name: 'Alex' }] })
  })

  it('says browser history is unavailable when this device has no tool for it', async () => {
    const output = await runCodingAgentChatTool(tools(), 'query_browser_history', { query: 'example' })
    expect(JSON.parse(output)).toMatchObject({
      ok: false,
      available: false,
      error: 'Browser history is not available on this device.',
      reason: 'Browser history is not available on this device.',
      items: [],
    })
  })

  it('rejects an unknown tool name', async () => {
    await expect(runCodingAgentChatTool(tools(), 'Bash', {})).rejects.toThrow('Unknown tool: Bash')
  })
})
