import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { deviceStorageKeys } from '../services/deviceStore'
import { useDeviceAppMode } from './useDeviceAppMode'

const key = deviceStorageKeys.appMode.name

function memoryStorage() {
  const items = new Map<string, string>()
  return {
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => { items.set(name, value) },
    removeItem: (name: string) => { items.delete(name) },
    clear: () => { items.clear() },
    key: (index: number) => [...items.keys()][index] ?? null,
    get length() { return items.size },
  } satisfies Storage
}

describe('useDeviceAppMode', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

  afterEach(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  it('a chosen mode reads back on the next mount', () => {
    Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true })
    const first = renderHook(() => useDeviceAppMode())
    act(() => { first.result.current[1]('advanced') })
    expect(first.result.current[0]).toBe('advanced')
    expect(globalThis.localStorage.getItem(key)).toBe('advanced')
    first.unmount()
    const second = renderHook(() => useDeviceAppMode())
    expect(second.result.current[0]).toBe('advanced')
    second.unmount()
  })

  it('an unknown stored value reads as basic', () => {
    const storage = memoryStorage()
    storage.setItem(key, 'weird')
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
    const { result, unmount } = renderHook(() => useDeviceAppMode())
    expect(result.current[0]).toBe('basic')
    unmount()
  })

  it('with no storage it still switches', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('blocked') },
    })
    const { result } = renderHook(() => useDeviceAppMode())
    expect(result.current[0]).toBe('basic')
    act(() => { result.current[1]('advanced') })
    expect(result.current[0]).toBe('advanced')
  })
})
