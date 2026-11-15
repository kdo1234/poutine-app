import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { withMapEntries, type AppSettingsEntriesChange } from '../platform/appSettingsChange'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { useModelInvocations } from './useModelInvocations'

/** Main's settings store in miniature: one serial queue, every write applied to the current settings. */
function settingsStore(initial: Record<string, unknown>) {
  let settings = structuredClone(initial)
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = (patchFor: (current: Record<string, unknown>) => Record<string, unknown>) => {
    const job = queue.then(() => {
      settings = { ...settings, ...patchFor(settings) }
      return { ok: true as const }
    })
    queue = job
    return job
  }
  return {
    api: {
      writeAppSettings: (patch: Record<string, unknown>) => enqueue(() => patch),
      writeAppSettingsEntries: (key: string, change: AppSettingsEntriesChange) => enqueue((current) => ({ [key]: withMapEntries(current[key], change) })),
    },
    settled: () => queue,
    current: () => settings,
  }
}

describe('useModelInvocations usage totals', () => {
  const originalPoutine = window.poutine
  afterEach(() => { window.poutine = originalPoutine })

  it('two windows that each finish a model call in the same instant keep both increments', async () => {
    const store = settingsStore({ usageTotals: { inputTokens: 100, outputTokens: 10, cachedTokens: 0, cachedTokenRecords: 0 } })
    window.poutine = store.api as unknown as typeof window.poutine
    const config = { provider: 'ollama' as const, model: 'test-model' }
    // Two windows booted from the same stored totals; neither has heard the other's write yet.
    const windows = [renderHook(() => useModelInvocations({ vaultPath: noVaultSelectedLabel, sessionId: 'window-a' })), renderHook(() => useModelInvocations({ vaultPath: noVaultSelectedLabel, sessionId: 'window-b' }))]
    for (const { result } of windows) act(() => result.current.setUsageTotals({ inputTokens: 100, outputTokens: 10, cachedTokens: 0, cachedTokenRecords: 0 }))
    act(() => {
      for (const [index, { result }] of windows.entries()) {
        const invocation = result.current.beginModelInvocation('chat', config, [{ id: 'm1', role: 'user', content: 'hi', createdAt: '2026-10-24T00:00:00.000Z' }])
        result.current.finishModelInvocation(invocation, { content: 'ok', inputTokens: 5 + index, outputTokens: 2, cachedTokens: 3, latencyMs: 1 })
      }
    })
    await store.settled()
    expect(store.current().usageTotals).toEqual({ inputTokens: 111, outputTokens: 14, cachedTokens: 6, cachedTokenRecords: 2 })
    expect(windows.map(({ result }) => result.current.usageTotals.inputTokens)).toEqual([105, 106])
  })
})
