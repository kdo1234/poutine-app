import { describe, expect, it, vi } from 'vitest'
import StallReporter from './stallReporter.mjs'

describe('StallReporter', () => {
  it('names the running spec when no test finishes within the window, and stays quiet when tests keep finishing', () => {
    vi.useFakeTimers()
    try {
      const stalls = []
      const reporter = new StallReporter({ stallMinutes: 5, onStall: (message) => stalls.push(message) })
      reporter.onBegin()
      reporter.onTestBegin({ location: { file: 'tests/electron/a.e2e.ts' }, title: 'first' })
      vi.advanceTimersByTime(4 * 60_000)
      reporter.onTestEnd()
      reporter.onTestBegin({ location: { file: 'tests/electron/b.e2e.ts' }, title: 'hangs' })
      vi.advanceTimersByTime(4 * 60_000)
      expect(stalls).toEqual([])
      vi.advanceTimersByTime(60_000)
      expect(stalls).toHaveLength(1)
      expect(stalls[0]).toContain('tests/electron/b.e2e.ts > hangs')
      expect(stalls[0]).toContain('5 minutes')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops watching when the run ends', () => {
    vi.useFakeTimers()
    try {
      const stalls = []
      const reporter = new StallReporter({ stallMinutes: 1, onStall: (message) => stalls.push(message) })
      reporter.onBegin()
      reporter.onEnd()
      vi.advanceTimersByTime(10 * 60_000)
      expect(stalls).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})
