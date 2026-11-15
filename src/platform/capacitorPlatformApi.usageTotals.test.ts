import { describe, expect, it, vi } from 'vitest'

// iOS path of a usage-totals `add` (useModelInvocations → updateAppSettingsEntries):
// CapacitorPlatformApi.writeAppSettingsEntries runs withMapEntries inside the settings
// write queue, reading settings/app-settings.json fresh for each write.
const files = vi.hoisted(() => new Map<string, string>())

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn((name: string) => {
    if (name !== 'PoutineVault') return {}
    return {
      getWindowIdentity: vi.fn(async () => ({ windowId: 'ios_scene_primary', sceneId: 'scene.primary', platform: 'ios' })),
      readFile: vi.fn(async ({ path }: { path: string }) => {
        const content = files.get(path)
        if (content === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return { content }
      }),
      writeFile: vi.fn(async ({ path, content }: { path: string; content: string }) => {
        // A native write yields before it lands, so queued writes would interleave without the queue.
        await new Promise((resolve) => setTimeout(resolve, 1))
        files.set(path, content)
        return { ok: true }
      }),
      addListener: vi.fn(async () => ({ remove: vi.fn() })),
    }
  }),
}))
vi.stubGlobal('Capacitor', { isPluginAvailable: () => true })

import { CapacitorPlatformApi } from './capacitorPlatformApi'

function usageTotals() {
  return (JSON.parse(files.get('settings/app-settings.json') ?? '{}') as { usageTotals?: unknown }).usageTotals
}

describe('iOS usage totals add', () => {
  it('sums every add, concurrent ones included, into settings/app-settings.json', async () => {
    files.set('settings/app-settings.json', `${JSON.stringify({ theme: 'system', usageTotals: { inputTokens: 5, keep: 'me' } })}\n`)
    const api = new CapacitorPlatformApi()
    // @ts-expect-error private field access for test setup
    api._vaultRoot = '/vault'
    await Promise.all([
      api.writeAppSettingsEntries('usageTotals', { add: { inputTokens: 10, outputTokens: 2 } }),
      api.writeAppSettingsEntries('usageTotals', { add: { inputTokens: 1, outputTokens: 3 } }),
      api.writeAppSettingsEntries('usageTotals', { add: { inputTokens: 100 } }),
    ])
    expect(usageTotals()).toEqual({ inputTokens: 116, outputTokens: 5, keep: 'me' })
    expect(JSON.parse(files.get('settings/app-settings.json') ?? '{}')).toMatchObject({ theme: 'system' })
  })
})
