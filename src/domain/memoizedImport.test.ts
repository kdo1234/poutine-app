import { describe, expect, it } from 'vitest'
import { memoizedImport } from './memoizedImport'

describe('memoizedImport', () => {
  it('shares one in-flight load and keeps the result', async () => {
    const slot: { current: Promise<string> | null } = { current: null }
    let calls = 0
    const load = () => {
      calls += 1
      return Promise.resolve('ready')
    }
    const first = memoizedImport(slot, load)
    const second = memoizedImport(slot, load)
    expect(second).toBe(first)
    await expect(first).resolves.toBe('ready')
    await expect(memoizedImport(slot, load)).resolves.toBe('ready')
    expect(calls).toBe(1)
  })

  it('clears the slot when the load fails so the next call tries again', async () => {
    const slot: { current: Promise<string> | null } = { current: null }
    let calls = 0
    const load = () => {
      calls += 1
      return calls === 1 ? Promise.reject(new Error('nope')) : Promise.resolve('ready')
    }
    await expect(memoizedImport(slot, load)).rejects.toThrow('nope')
    expect(slot.current).toBeNull()
    await expect(memoizedImport(slot, load)).resolves.toBe('ready')
    expect(calls).toBe(2)
  })
})
