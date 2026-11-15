import { describe, expect, it, vi } from 'vitest'
import { createCodingAgentModelCatalog } from './codingAgentModelCatalog'

const codexJson = { models: [{ slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }] }] }

describe('coding agent model catalog', () => {
  it('lists Codex models through the CLI with the run environment and keeps them ten minutes', async () => {
    let clock = 0
    const listCodex = vi.fn(async () => codexJson)
    const env = vi.fn(async () => ({ PATH: '/usr/bin' }))
    const catalog = createCodingAgentModelCatalog({ env, listCodex, now: () => clock })
    const first = await catalog.list('codex')
    expect(first).toEqual({ ok: true, models: [{ id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: ['high'] }] })
    expect(env).toHaveBeenCalledWith('codex')
    expect(listCodex).toHaveBeenCalledWith({ PATH: '/usr/bin' })
    clock = 9 * 60_000
    await catalog.list('codex')
    expect(listCodex).toHaveBeenCalledTimes(1)
    clock = 11 * 60_000
    await catalog.list('codex')
    expect(listCodex).toHaveBeenCalledTimes(2)
  })

  it('reports a failed listing and does not keep it', async () => {
    const listCodex = vi.fn().mockRejectedValueOnce(new Error('signed out')).mockResolvedValueOnce(codexJson)
    const catalog = createCodingAgentModelCatalog({ env: () => ({}), listCodex })
    expect(await catalog.list('codex')).toEqual({ ok: false, reason: 'list-failed' })
    expect((await catalog.list('codex')).ok).toBe(true)
  })

  it('lists nothing for Claude Code and refuses an unknown agent', async () => {
    const catalog = createCodingAgentModelCatalog({ env: () => ({}) })
    expect(await catalog.list('claude-code')).toEqual({ ok: true, models: [] })
    expect(await catalog.list('ollama')).toEqual({ ok: false, reason: 'unknown-agent' })
  })

  it('starts a Copilot client, lists its models and stops it', async () => {
    const client = { start: vi.fn(async () => undefined), listModels: vi.fn(async () => [{ id: 'gpt-x', name: 'GPT X' }]), stop: vi.fn(async () => undefined) }
    const catalog = createCodingAgentModelCatalog({ env: () => ({}), copilotClient: () => client })
    expect(await catalog.list('copilot')).toEqual({ ok: true, models: [{ id: 'gpt-x', label: 'GPT X', efforts: [] }] })
    expect(client.stop).toHaveBeenCalled()
  })
})
