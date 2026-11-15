import { describe, expect, it, vi } from 'vitest'
import { boundedCache, memoizeByKey } from './boundedCache'

describe('boundedCache', () => {
  it('evicts the least recently used entry past its bound, a read counting as a use', () => {
    const cache = boundedCache<string, number>(2)
    cache.set('a', 1)
    cache.set('b', 2)
    expect(cache.get('a')).toBe(1)
    cache.set('c', 3)
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBe(1)
    expect(cache.get('c')).toBe(3)
    expect(cache.size()).toBe(2)
  })

  it('rewriting a key replaces it without evicting another', () => {
    const cache = boundedCache<string, number>(2)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('a', 10)
    expect(cache.size()).toBe(2)
    expect(cache.get('a')).toBe(10)
    expect(cache.get('b')).toBe(2)
  })

  it('invalidates one key and clears every key', () => {
    const cache = boundedCache<string, number>(3)
    cache.set('a', 1)
    cache.set('b', 2)
    expect(cache.invalidate('a')).toBe(true)
    expect(cache.invalidate('a')).toBe(false)
    expect(cache.get('a')).toBeUndefined()
    cache.clear()
    expect(cache.size()).toBe(0)
  })

  it('keeps an undefined value as present', () => {
    const cache = boundedCache<string, number | undefined>(1)
    cache.set('a', undefined)
    cache.set('b', 2)
    expect(cache.size()).toBe(1)
    expect(cache.get('b')).toBe(2)
  })

  it.each([0, -1, 1.5, Number.NaN])('refuses a bound of %s', (bound) => {
    expect(() => boundedCache(bound)).toThrow(RangeError)
  })
})

describe('memoizeByKey', () => {
  it('creates once per key and again for a key pushed out by newer ones', () => {
    const create = vi.fn((key: string) => ({ key }))
    const get = memoizeByKey(create, 2)
    const a = get('a')
    expect(get('a')).toBe(a)
    get('b')
    get('c')
    expect(create).toHaveBeenCalledTimes(3)
    expect(get('a')).not.toBe(a)
    expect(create).toHaveBeenCalledTimes(4)
  })
})
