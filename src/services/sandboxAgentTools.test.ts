import { describe, expect, it } from 'vitest'
import manifest from '../../shared/contracts/sandbox-agent-tools.json' with { type: 'json' }
import { isSandboxBridgeMethod, sandboxBridgeMethods } from './sandboxAgentProtocol'
import { sandboxAgentTools, sandboxBridgeToolNames } from './sandboxAgentTools'
import { createSandboxBridgeHandler, sandboxListableKinds } from './sandboxBridge'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { poutineViewConfigs } from '../domain/poutineViewBlock'
import { objectKinds } from '../domain/objectKindConfig'
import { sandboxDeletableKinds, sandboxWritableKinds } from '../domain/aiFieldPolicy'
import { peopleContextDescription } from '../domain/peopleContext'

describe('sandbox agent tool manifest (shared with the Python sidecar)', () => {
  it('declares every tool once with an access class, a location and an object schema', () => {
    const names = sandboxAgentTools.map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length)
    for (const tool of sandboxAgentTools) {
      expect(['read', 'write', 'compute'], tool.name).toContain(tool.access)
      expect(['bridge', 'sidecar'], tool.name).toContain(tool.runsIn)
      expect(tool.description.length, tool.name).toBeGreaterThan(10)
      expect(tool.inputSchema.type, tool.name).toBe('object')
    }
  })

  it('lets list_objects page through every object kind, in the manifest and in the bridge', () => {
    const listObjects = sandboxAgentTools.find((tool) => tool.name === 'list_objects')
    const kindEnum = (listObjects?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined)?.kind?.enum ?? []
    expect([...kindEnum].sort()).toEqual([...objectKinds].sort())
    expect([...sandboxListableKinds].sort()).toEqual([...objectKinds].sort())
    for (const name of ['list_objects', 'query_tasks']) {
      const tool = sandboxAgentTools.find((item) => item.name === name)
      const status = (tool?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined)?.status
      expect(status?.enum, name).toContain('notDone')
      expect(status?.enum, name).toContain('skipped')
      const sort = (tool?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined)?.sort
      const registrySorts: string[] = []
      const seen = new Set<string>()
      for (const config of Object.values(poutineViewConfigs)) {
        for (const word of config.sorts) {
          if (seen.has(word)) continue
          seen.add(word)
          registrySorts.push(word)
        }
      }
      expect(sort?.enum, name).toEqual(registrySorts)
      expect(JSON.stringify(tool?.inputSchema), name).not.toContain('$include')
    }
    const rawTasks = manifest.tools.find((tool) => tool.name === 'query_tasks')
    expect((rawTasks?.inputSchema.properties as Record<string, unknown> | undefined)?.$include).toBe('taskListFilters')
  })

  it('pins create and delete kinds to the sandbox write allowlist', () => {
    const writable = sandboxWritableKinds
    const deletable = sandboxDeletableKinds
    const kindEnum = (name: string) => {
      const tool = sandboxAgentTools.find((item) => item.name === name)
      return (tool?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined)?.kind?.enum ?? []
    }
    expect([...kindEnum('create_object')].sort()).toEqual([...writable].sort())
    expect([...kindEnum('delete_object')].sort()).toEqual([...deletable].sort())
    expect(kindEnum('create_object')).not.toContain('routine')
    expect(kindEnum('create_object')).not.toContain('report')
    expect(kindEnum('delete_object')).toContain('source')
    expect(kindEnum('delete_object')).not.toContain('routine')
    expect([...kindEnum('list_objects')].sort()).toEqual([...objectKinds].sort())
  })

  it('pins query_people, read_object, and query_day to the chat catalog', () => {
    const description = (name: string) => sandboxAgentTools.find((tool) => tool.name === name)?.description
    expect(description('query_people')).toBe(peopleContextDescription)
    expect(description('query_people')).toBe(chatToolByName('query_people')?.description)
    expect(description('read_object')).toBe(chatToolByName('read_object')?.description)
    expect(description('query_day')).toBe(chatToolByName('query_day')?.description)
    expect(description('query_day')).toContain('papers')
  })

  it('is the bridge allowlist: bridge tools + internal methods, never sidecar tools', () => {
    expect([...sandboxBridgeMethods].sort()).toEqual([...sandboxBridgeToolNames, ...manifest.bridgeMethods].sort())
    expect(isSandboxBridgeMethod('run_python')).toBe(false)
    expect(isSandboxBridgeMethod('read_object')).toBe(true)
  })

  it('is exactly what the renderer bridge handler dispatches', async () => {
    const handler = createSandboxBridgeHandler({
      queryTools: () => null,
      loadObject: () => undefined,
      saveObject: async () => {},
      runModel: async () => ({ text: '', toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } }),
    })
    for (const method of sandboxBridgeMethods) {
      const outcome = await handler.handle(method, {}).then(() => 'ok', (error: { code?: string }) => error.code)
      expect(outcome, method).not.toBe('unknown_method')
    }
    await expect(handler.handle('run_python', {})).rejects.toMatchObject({ code: 'unknown_method' })
  })

  it('lets agents read the whole vault and compute only inside the sandbox', () => {
    const byName = new Map(sandboxAgentTools.map((tool) => [tool.name, tool]))
    for (const name of ['search_vault', 'list_objects', 'read_object']) {
      expect(byName.get(name)).toMatchObject({ access: 'read', runsIn: 'bridge' })
    }
    expect(byName.get('run_python')).toMatchObject({ access: 'compute', runsIn: 'sidecar' })
  })
})
