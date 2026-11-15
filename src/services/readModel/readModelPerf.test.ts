import { afterEach, describe, expect, it } from 'vitest'
import { isReadModelPerfNote, noteReadModelPerf, setReadModelPerfNote, slowReadModelPerfMs } from './readModelPerf'

describe('read model perf notes', () => {
  afterEach(() => setReadModelPerfNote(null))

  it('stays quiet at 250 ms and notes a slower read', () => {
    const seen: Array<{ event: string; durationMs: number; count: number }> = []
    setReadModelPerfNote((event, durationMs, count) => { seen.push({ event, durationMs, count }) })
    noteReadModelPerf('perf.search', slowReadModelPerfMs, 3)
    noteReadModelPerf('perf.list_query', slowReadModelPerfMs + 1, 4)
    expect(seen).toEqual([{ event: 'perf.list_query', durationMs: slowReadModelPerfMs + 1, count: 4 }])
  })

  it('accepts a numeric note and refuses a bad shape', () => {
    expect(isReadModelPerfNote({ type: 'perf', event: 'perf.search', durationMs: 300, count: 1 })).toBe(true)
    expect(isReadModelPerfNote({ type: 'perf', event: 'perf.list_query', durationMs: 300, count: 0 })).toBe(true)
    expect(isReadModelPerfNote({ type: 'perf', event: 'perf.search', durationMs: '300', count: 1 })).toBe(false)
    expect(isReadModelPerfNote({ type: 'perf', event: 'other', durationMs: 300, count: 1 })).toBe(false)
    expect(isReadModelPerfNote(null)).toBe(false)
  })
})
