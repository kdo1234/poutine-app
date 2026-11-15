import { describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { listCodingAgentModels } from './codingAgentModelList'

describe('listCodingAgentModels', () => {
  it('lists nothing on a host without the bridge', async () => {
    initPlatformApi(testPlatformApi({}))
    expect(await listCodingAgentModels('codex')).toEqual({ ok: true, models: [] })
  })

  it('asks main for that agent\'s list', async () => {
    const codingAgentListModels = vi.fn(async () => ({ ok: false as const, reason: 'list-failed' as const }))
    initPlatformApi(testPlatformApi({ codingAgentListModels }))
    expect(await listCodingAgentModels('copilot')).toEqual({ ok: false, reason: 'list-failed' })
    expect(codingAgentListModels).toHaveBeenCalledWith('copilot')
  })
})
