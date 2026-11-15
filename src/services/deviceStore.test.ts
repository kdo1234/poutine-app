import { afterEach, describe, expect, it } from 'vitest'
import { deviceStorage, deviceStorageKeys, type DeviceStorageKeyId } from './deviceStore'

const keyIds = Object.keys(deviceStorageKeys) as DeviceStorageKeyId[]

describe('deviceStore', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

  afterEach(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  it('deviceStorageKeys names are unique and start with poutine.', () => {
    const names = keyIds.map((id) => deviceStorageKeys[id].name)
    expect(new Set(names).size).toBe(names.length)
    expect(names.every((name) => name.startsWith('poutine.'))).toBe(true)
  })

  it('deviceStorage returns the global storage', () => {
    const fake = { getItem: () => null } as unknown as Storage
    Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true })
    expect(deviceStorage()).toBe(fake)
    Reflect.deleteProperty(globalThis, 'localStorage')
  })

  it('deviceStorage returns null when reading the global throws', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked')
      },
    })
    expect(deviceStorage()).toBeNull()
  })

  it('deviceStorage returns null when there is no storage', () => {
    Reflect.deleteProperty(globalThis, 'localStorage')
    expect(deviceStorage()).toBeNull()
  })
})
