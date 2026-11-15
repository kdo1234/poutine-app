import { describe, expect, it } from 'vitest'
import { indexServicePortsToEvict, maxIndexServicePortsPerWindow } from './indexServicePortLimit'

// SEC-1: a renderer that calls index-service:connect in a loop can't open unbounded channels
// into the index service: past the per-window limit its oldest ports are closed.

describe('index service ports per window', () => {
  it('keeps at most the limit: the oldest ports go first', () => {
    const ports = new Set<string>()
    const evicted: string[] = []
    for (let index = 1; index <= 20; index += 1) {
      for (const id of indexServicePortsToEvict(ports)) {
        ports.delete(id)
        evicted.push(id)
      }
      ports.add(`window_7_${index}`)
    }
    expect(ports.size).toBe(maxIndexServicePortsPerWindow)
    expect([...ports]).toEqual(Array.from({ length: maxIndexServicePortsPerWindow }, (_, index) => `window_7_${20 - maxIndexServicePortsPerWindow + 1 + index}`))
    expect(evicted[0]).toBe('window_7_1')
  })

  it('evicts nothing under the limit', () => {
    expect(indexServicePortsToEvict(new Set(['a']))).toEqual([])
  })
})
