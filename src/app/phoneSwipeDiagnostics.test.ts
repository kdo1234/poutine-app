import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as runtimeDiagnostics from '../services/runtimeDiagnostics'
import { deviceStorageKeys } from '../services/deviceStore'
import { debugPhoneSwipe } from './phoneSwipeDiagnostics'

const buildInfo = vi.hoisted(() => ({ mode: 'prod' as 'prod' | 'dev-bundled' | 'dev-live' }))

vi.mock('./buildInfo', async () => {
  const actual = (await vi.importActual('./buildInfo')) as Record<string, unknown>
  return { ...actual, buildInfo }
})

function installStorage() {
  const items = new Map<string, string>()
  const storage = {
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => { items.set(name, value) },
    removeItem: (name: string) => { items.delete(name) },
    clear: () => { items.clear() },
    key: (index: number) => [...items.keys()][index] ?? null,
  }
  Object.defineProperty(storage, 'length', { get: () => items.size })
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
  return storage
}

describe('phone swipe diagnostics', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

  beforeEach(() => {
    vi.spyOn(runtimeDiagnostics, 'recordRuntimeDiagnostic').mockImplementation(() => undefined)
    buildInfo.mode = 'prod'
    installStorage()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  it('stays off in prod when the flag is set', () => {
    globalThis.localStorage.setItem(deviceStorageKeys.phoneSwipeDebug.name, 'true')
    buildInfo.mode = 'prod'
    debugPhoneSwipe('swipe')
    expect(globalThis.localStorage.getItem(deviceStorageKeys.phoneSwipeDebug.name)).toBe('true')
    expect(runtimeDiagnostics.recordRuntimeDiagnostic).not.toHaveBeenCalled()
  })

  it('is on in dev when the flag is set', () => {
    globalThis.localStorage.setItem(deviceStorageKeys.phoneSwipeDebug.name, 'true')
    buildInfo.mode = 'dev-bundled'
    debugPhoneSwipe('swipe', { edge: 'left' })
    expect(runtimeDiagnostics.recordRuntimeDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      category: 'phone-swipe',
      event: 'swipe',
      details: expect.objectContaining({ edge: 'left' }),
    }))
  })
})
