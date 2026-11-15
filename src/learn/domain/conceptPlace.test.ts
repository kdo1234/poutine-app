// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_PLACES, loadConceptPlace, saveConceptPlace } from './conceptPlace'
import { MemoryStorage } from './__fixtures__/memoryStorage'

beforeEach(() => {
  vi.stubGlobal('localStorage', new MemoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('conceptPlace', () => {
  it('remembers each page’s tab and scroll', () => {
    saveConceptPlace('softmax', { tab: 'run', scrollTop: 412.6 })
    expect(loadConceptPlace('softmax')).toEqual({ tab: 'run', scrollTop: 413 })
    expect(loadConceptPlace('bpe')).toBeNull()
  })

  it('keeps at most MAX_PLACES pages, dropping the oldest', () => {
    for (let i = 0; i <= MAX_PLACES; i += 1) saveConceptPlace(`p${i}`, { tab: 'read', scrollTop: i })
    expect(loadConceptPlace('p0')).toBeNull()
    expect(loadConceptPlace(`p${MAX_PLACES}`)).toEqual({ tab: 'read', scrollTop: MAX_PLACES })
  })

  it('ignores corrupt storage and a failing storage', () => {
    globalThis.localStorage.setItem('poutine.learn.places.v1', '{not json')
    expect(loadConceptPlace('softmax')).toBeNull()
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => saveConceptPlace('softmax', { tab: 'read', scrollTop: 0 })).not.toThrow()
  })
})
