import { afterEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  listeners: [] as Array<(value: { category: string; scale: number }) => void>,
  scale: 21 / 17,
}))

vi.mock('@capacitor/core', () => ({
  registerPlugin: () => ({
    addListener: (_event: string, listener: (value: { category: string; scale: number }) => void) => {
      native.listeners.push(listener)
      return Promise.resolve({ remove: () => Promise.resolve() })
    },
    getTextScale: () => Promise.resolve({ category: 'UICTContentSizeCategoryXXL', scale: native.scale }),
  }),
}))

import { clampSystemTextScale, subscribeSystemTextScale, systemTextScaleMax } from './systemTextScale'
import { at } from '../test/at';

afterEach(() => {
  delete (globalThis as { Capacitor?: unknown }).Capacitor
  native.listeners.length = 0
})

describe('system text scale (SM6: iOS Dynamic Type is the type-scale base)', () => {
  it('is 1 on a host with no PoutineTextSize plugin (desktop)', () => {
    const listener = vi.fn()
    subscribeSystemTextScale(listener)()
    expect(listener).not.toHaveBeenCalled()
    expect(clampSystemTextScale(undefined)).toBe(1)
  })

  it('reads the content-size category scale, follows changes, and holds the largest sizes to the cap', async () => {
    ;(globalThis as { Capacitor?: unknown }).Capacitor = { isPluginAvailable: (name: string) => name === 'PoutineTextSize' }
    const seen: number[] = []
    const stop = subscribeSystemTextScale((scale) => seen.push(scale))
    await vi.waitFor(() => expect(seen).toEqual([21 / 17]))
    at(native.listeners, 0)({ category: 'UICTContentSizeCategoryAccessibilityXXXL', scale: 53 / 17 })
    expect(seen.at(-1)).toBe(systemTextScaleMax)
    stop()
    at(native.listeners, 0)({ category: 'UICTContentSizeCategoryL', scale: 1 })
    expect(seen).toHaveLength(2)
  })
})
