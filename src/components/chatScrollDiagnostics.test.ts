import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as runtimeDiagnostics from '../services/runtimeDiagnostics'
import { deviceStorageKeys } from '../services/deviceStore'
import { recordChatScrollDiagnostic } from './chatScrollDiagnostics'

const buildInfo = vi.hoisted(() => ({ mode: 'prod' as 'prod' | 'dev-bundled' | 'dev-live' }))

vi.mock('../app/buildInfo', async () => {
  const actual = (await vi.importActual('../app/buildInfo')) as Record<string, unknown>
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

describe('chat scroll diagnostics', () => {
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
    globalThis.localStorage.setItem(deviceStorageKeys.chatScrollDebug.name, '1')
    buildInfo.mode = 'prod'
    recordChatScrollDiagnostic('scroll')
    expect(buildInfo.mode).toBe('prod')
    expect(runtimeDiagnostics.recordRuntimeDiagnostic).not.toHaveBeenCalled()
  })

  it('is on in dev when the flag is set', () => {
    globalThis.localStorage.setItem(deviceStorageKeys.chatScrollDebug.name, '1')
    buildInfo.mode = 'dev-bundled'
    recordChatScrollDiagnostic('scroll', { chatId: 'c1' })
    expect(runtimeDiagnostics.recordRuntimeDiagnostic).toHaveBeenCalledWith({
      category: 'chat_scroll',
      event: 'scroll',
      details: { chatId: 'c1' },
    })
  })

  it('remembers only the 200 newest throttle keys (Y13)', () => {
    globalThis.localStorage.setItem(deviceStorageKeys.chatScrollDebug.name, '1')
    buildInfo.mode = 'dev-bundled'
    const log = (key: string) => recordChatScrollDiagnostic('scroll', {}, { throttleMs: 3_600_000, key })
    const calls = () => vi.mocked(runtimeDiagnostics.recordRuntimeDiagnostic).mock.calls.length
    for (let n = 0; n < 201; n += 1) log(`key-${n}`)
    expect(calls()).toBe(201)
    log('key-200')
    expect(calls()).toBe(201) // newest is still throttled
    log('key-0')
    expect(calls()).toBe(202) // oldest was evicted, so it logs again
  })
})
