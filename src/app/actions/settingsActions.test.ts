import { describe, expect, it, vi } from 'vitest'
import { createActionRegistry } from './actionRegistry'
import { refreshOllamaAction, registerSettingsActions, reloadOfficialExtractorAction } from './settingsActions'

describe('settings actions', () => {
  it('each id reaches its handler', async () => {
    const actions = createActionRegistry({ notify: vi.fn() })
    const handlers = { refreshOllama: vi.fn(), reloadOfficialExtractor: vi.fn(async () => undefined) }
    registerSettingsActions(actions, handlers)
    await refreshOllamaAction(actions)
    await reloadOfficialExtractorAction(actions)
    expect(handlers.refreshOllama).toHaveBeenCalledTimes(1)
    expect(handlers.reloadOfficialExtractor).toHaveBeenCalledTimes(1)
  })

  it('a failing handler notifies once and does not reject (UI-4)', async () => {
    const notify = vi.fn()
    const actions = createActionRegistry({ notify })
    registerSettingsActions(actions, { refreshOllama: async () => { throw new Error('offline') }, reloadOfficialExtractor: vi.fn() })
    await expect(refreshOllamaAction(actions)).resolves.toBeUndefined()
    expect(notify).toHaveBeenCalledTimes(1)
  })
})
