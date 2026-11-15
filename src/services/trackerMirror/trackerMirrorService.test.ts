import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyMirrorRunCounts, type MirrorLink, type MirrorRunSummary } from '../../domain/trackerMirror/mirrorTypes'
import { createTrackerMirrorService, trackerMirrorLeaseHeldMessage, trackerMirrorPollIntervalMs, type TrackerMirrorDeviceState } from './trackerMirrorService'
import { at } from '../../test/at';

function link(id: string, overrides: Partial<MirrorLink> = {}): MirrorLink {
  return {
    id,
    tracker: 'mock',
    siteUrl: 'http://127.0.0.1:1',
    external: { projectKey: 'MOCK' },
    poutineProjectId: 'project_alpha',
    enabled: true,
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  }
}

function harness(options: { tokens?: readonly string[]; links: MirrorLink[]; result?: (link: MirrorLink, since?: string) => Partial<MirrorRunSummary>; acquireRunLease?: () => Promise<boolean> }) {
  let now = Date.parse('2026-09-27T10:00:00Z')
  let state: Record<string, TrackerMirrorDeviceState> = {}
  const runs: Array<{ linkId: string; since?: string }> = []
  const service = createTrackerMirrorService({
    loadLinks: () => Promise.resolve(options.links),
    canRun: (target) => Promise.resolve(!options.tokens || options.tokens.includes(target.id)),
    loadState: () => Promise.resolve(structuredClone(state)),
    saveState: (next) => {
      state = structuredClone(next)
      return Promise.resolve()
    },
    runLink: (target, runOptions) => {
      runs.push({ linkId: target.id, ...(runOptions.since ? { since: runOptions.since } : {}) })
      const iso = new Date(now).toISOString()
      return Promise.resolve({
        linkId: target.id,
        startedAt: iso,
        finishedAt: iso,
        full: !runOptions.since,
        counts: emptyMirrorRunCounts(),
        openConflicts: 0,
        itemErrors: [],
        remoteCursor: `cursor-${runs.length}`,
        ...(options.result?.(target, runOptions.since) ?? {}),
      })
    },
    now: () => now,
    ...(options.acquireRunLease ? { acquireRunLease: options.acquireRunLease } : {}),
  })
  return {
    service,
    runs,
    state: () => state,
    advance: (ms: number) => { now += ms },
  }
}

describe('tracker mirror service — one window per vault (run lease)', () => {
  it('two windows on one vault: only the lease holder polls; the other runs nothing and its "Sync Now" refuses', async () => {
    let holder: string | null = null
    const lease = (window: string) => () => {
      holder ??= window
      return Promise.resolve(holder === window)
    }
    const links = [link('mirror_a'), link('mirror_b')]
    const first = harness({ links, acquireRunLease: lease('first') })
    const second = harness({ links, acquireRunLease: lease('second') })

    await first.service.tick()
    await second.service.tick()
    expect(first.runs.map((entry) => entry.linkId)).toEqual(['mirror_a', 'mirror_b'])
    expect(second.runs).toEqual([])
    await expect(second.service.syncNow('mirror_a')).rejects.toThrow(trackerMirrorLeaseHeldMessage)
    expect(second.runs).toEqual([])

    // The holder closes: the other window takes over on its next poll.
    holder = null
    second.advance(trackerMirrorPollIntervalMs)
    await second.service.tick()
    expect(second.runs.map((entry) => entry.linkId)).toEqual(['mirror_a', 'mirror_b'])
  })

  it('renews the lease before each link and stops when it is lost', async () => {
    let grants = 1
    const service = harness({ links: [link('mirror_a'), link('mirror_b')], acquireRunLease: () => Promise.resolve(grants-- > 0) })
    await service.service.tick()
    expect(service.runs.map((entry) => entry.linkId)).toEqual(['mirror_a'])
  })
})

describe('tracker mirror service — every device with a token', () => {
  it('mirrors a link on every device that holds a token for it, each with its own', async () => {
    const links = [link('mirror_a'), link('mirror_b')]
    const both = harness({ tokens: ['mirror_a', 'mirror_b'], links })
    const onlyA = harness({ tokens: ['mirror_a'], links })
    await both.service.tick()
    await onlyA.service.tick()
    expect(both.runs.map((run) => run.linkId)).toEqual(['mirror_a', 'mirror_b'])
    expect(onlyA.runs.map((run) => run.linkId)).toEqual(['mirror_a'])
  })

  it('skips disabled links', async () => {
    const h = harness({ links: [link('mirror_a', { enabled: false })] })
    await h.service.tick()
    expect(h.runs).toEqual([])
  })

  it('refuses "Sync Now" on a device without a token for the link', async () => {
    const h = harness({ tokens: [], links: [link('mirror_a')] })
    await expect(h.service.syncNow('mirror_a')).rejects.toThrow(/access token/u)
    expect(h.runs).toEqual([])
  })
})

describe('tracker mirror service — schedule', () => {
  it('polls every 5 minutes, incrementally between hourly full listings', async () => {
    const h = harness({ links: [link('mirror_a')] })
    await h.service.tick()
    await h.service.tick()
    expect(h.runs).toEqual([{ linkId: 'mirror_a' }])
    h.advance(trackerMirrorPollIntervalMs)
    await h.service.tick()
    expect(h.runs[1]).toEqual({ linkId: 'mirror_a', since: 'cursor-1' })
    h.advance(60 * 60_000)
    await h.service.tick()
    expect(h.runs[2]).toEqual({ linkId: 'mirror_a' })
  })

  it('"Sync Now" runs a full listing immediately', async () => {
    const h = harness({ links: [link('mirror_a')] })
    await h.service.tick()
    const summary = at(await h.service.syncNow('mirror_a'), 0)
    expect(summary.full).toBe(true)
    expect(h.runs).toEqual([{ linkId: 'mirror_a' }, { linkId: 'mirror_a' }])
  })

  it('backs off exponentially after failures and resets after a success', async () => {
    let fail = true
    const h = harness({ links: [link('mirror_a')], result: () => (fail ? { error: 'offline', errorCode: 'network' } : {}) })
    await h.service.tick()
    expect(h.state().mirror_a).toMatchObject({ failures: 1, nextRunAt: Date.parse('2026-09-27T10:05:00Z') })
    h.advance(trackerMirrorPollIntervalMs)
    await h.service.tick()
    expect(h.state().mirror_a).toMatchObject({ failures: 2, nextRunAt: Date.parse('2026-09-27T10:15:00Z') })
    h.advance(10 * 60_000)
    fail = false
    await h.service.tick()
    expect(h.state().mirror_a).toMatchObject({ failures: 0, nextRunAt: Date.parse('2026-09-27T10:20:00Z') })
    expect(at(h.state(), 'mirror_a').lastSummary?.error).toBeUndefined()
  })

  it('waits at least as long as the tracker asks when rate limited', async () => {
    const h = harness({ links: [link('mirror_a')], result: () => ({ error: 'slow down', errorCode: 'rate-limited', retryAfterMs: 20 * 60_000 }) })
    await h.service.tick()
    expect(at(h.state(), 'mirror_a').nextRunAt).toBe(Date.parse('2026-09-27T10:20:00Z'))
  })

  it('keeps the incremental cursor from before a failed run', async () => {
    let fail = false
    const h = harness({ links: [link('mirror_a')], result: () => (fail ? { error: 'x', errorCode: 'http', remoteCursor: undefined } : {}) })
    await h.service.tick()
    fail = true
    h.advance(trackerMirrorPollIntervalMs)
    await h.service.tick()
    expect(at(h.state(), 'mirror_a').remoteCursor).toBe('cursor-1')
  })

  it('never runs the same link twice at once', async () => {
    const h = harness({ links: [link('mirror_a')] })
    await Promise.all([h.service.syncNow('mirror_a'), h.service.syncNow('mirror_a'), h.service.tick()])
    expect(h.runs).toHaveLength(1)
  })
})

describe('tracker mirror service — timer', () => {
  afterEach(() => { vi.useRealTimers() })

  function timed(links: MirrorLink[]) {
    let state: Record<string, TrackerMirrorDeviceState> = {}
    const loadLinks = vi.fn(() => Promise.resolve(links))
    const runLink = vi.fn((target: MirrorLink) => Promise.resolve<MirrorRunSummary>({
      linkId: target.id, startedAt: '', finishedAt: '', full: true, counts: emptyMirrorRunCounts(), openConflicts: 0, itemErrors: [],
    }))
    const service = createTrackerMirrorService({
      loadLinks,
      canRun: (target) => Promise.resolve(target.id !== 'mirror_other'),
      loadState: () => Promise.resolve(structuredClone(state)),
      saveState: (next) => { state = structuredClone(next); return Promise.resolve() },
      runLink,
    })
    return { service, loadLinks, runLink }
  }

  it('does not wake every tick while no link runs on this device (idle app: no 30 s file reads)', async () => {
    vi.useFakeTimers()
    const t = timed([link('mirror_other')])
    t.service.start(30_000)
    await vi.advanceTimersByTimeAsync(trackerMirrorPollIntervalMs - 1_000)
    expect(t.loadLinks).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.loadLinks).toHaveBeenCalledTimes(2)
    t.service.stop()
  })

  it('reports a timed tick whose links or state cannot be read, runs nothing, and keeps polling (READ-2)', async () => {
    vi.useFakeTimers()
    const unreadable = new Error('settings/tracker-mirror.json could not be read')
    const loadLinks = vi.fn(() => Promise.reject(unreadable))
    const runLink = vi.fn()
    const onTickError = vi.fn()
    const service = createTrackerMirrorService({
      loadLinks,
      canRun: () => Promise.resolve(true),
      loadState: () => Promise.resolve({}),
      saveState: () => Promise.resolve(),
      runLink,
      onTickError,
    })
    service.start(30_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(onTickError).toHaveBeenCalledWith(unreadable)
    await vi.advanceTimersByTimeAsync(trackerMirrorPollIntervalMs)
    expect(loadLinks).toHaveBeenCalledTimes(2)
    expect(onTickError).toHaveBeenCalledTimes(2)
    expect(runLink).not.toHaveBeenCalled()
    service.stop()
  })

  it('wakes when a link here is next due, not every tick', async () => {
    vi.useFakeTimers()
    const t = timed([link('mirror_a')])
    t.service.start(30_000)
    await vi.advanceTimersByTimeAsync(trackerMirrorPollIntervalMs - 1_000)
    expect(t.runLink).toHaveBeenCalledTimes(1)
    expect(t.loadLinks).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.runLink).toHaveBeenCalledTimes(2)
    t.service.stop()
    await vi.advanceTimersByTimeAsync(3 * trackerMirrorPollIntervalMs)
    expect(t.runLink).toHaveBeenCalledTimes(2)
  })
})

describe('trackerMirrorService polling with an unreadable links file (READ-2)', () => {
  it('runs nothing, reports the error and does not reject', async () => {
    const errors: unknown[] = []
    const runLink = vi.fn()
    const service = createTrackerMirrorService({
      loadLinks: async () => { throw new Error('tracker-mirror.json could not be read') },
      canRun: () => Promise.resolve(true),
      loadState: async () => ({}),
      saveState: async () => undefined,
      runLink,
      onTickError: (error) => errors.push(error),
    })

    await expect(service.tick()).resolves.toBeUndefined()
    expect(runLink).not.toHaveBeenCalled()
    expect(String(errors[0])).toMatch(/could not be read/u)
  })
})
