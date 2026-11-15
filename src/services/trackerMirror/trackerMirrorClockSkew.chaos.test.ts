/**
 * Clock-skew chaos for the tracker mirror poller (trackerMirrorService.ts): the
 * device's clock jumps forward or back by minutes to days, then is corrected. The
 * poll state (nextRunAt, lastFullSyncAt) is device-local but stamped by that
 * clock. The "updated since" cursor itself comes from the tracker's timestamps
 * (mirrorEngine), so the local clock only decides WHEN to poll.
 *
 * Liveness: once the clock is corrected the link is polled at least every poll
 * interval (plus a tick) of real time, and gets a full listing at least every
 * full-sync period (plus a poll interval). A clock that was ahead by less than
 * the poller's own longest wait (backoff + interval) is indistinguishable from a
 * backoff, so that much extra wait is allowed once.
 */
import { describe, expect, it } from 'vitest'
import { emptyMirrorRunCounts, type MirrorLink } from '../../domain/trackerMirror/mirrorTypes'
import { chaosTestTimeout, forEachChaosSeed } from '../../test/chaosTesting'
import { createTrackerMirrorService, trackerMirrorFullSyncEveryMs, trackerMirrorPollDue, trackerMirrorMaxBackoffMs, trackerMirrorPollIntervalMs, trackerMirrorTickMs, type TrackerMirrorDeviceState } from './trackerMirrorService'

const minute = 60_000
const hour = 60 * minute

const link: MirrorLink = {
  id: 'mirror_skew',
  tracker: 'mock',
  siteUrl: 'http://127.0.0.1:1',
  external: { projectKey: 'MOCK' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  createdAt: '2026-09-01T00:00:00Z',
}

describe('tracker mirror polling under clock skew (chaos)', () => {
  it('keeps polling (and doing full listings) on time after the clock jumps and is corrected', async () => {
    await forEachChaosSeed('mirror.clockSkew', { seeds: [1, 2, 3, 4, 5, 6] }, async (random) => {
      let real = Date.parse('2026-09-27T10:00:00Z')
      let offset = 0
      let state: Record<string, TrackerMirrorDeviceState> = {}
      const polls: Array<{ at: number; full: boolean }> = []
      const service = createTrackerMirrorService({
        loadLinks: async () => [link],
        canRun: async () => true,
        loadState: async () => structuredClone(state),
        saveState: async (next) => { state = structuredClone(next) },
        runLink: async (target, options) => {
          polls.push({ at: real, full: !options.since })
          const iso = new Date(real).toISOString()
          return { linkId: target.id, startedAt: iso, finishedAt: iso, full: !options.since, counts: emptyMirrorRunCounts(), openConflicts: 0, itemErrors: [], remoteCursor: iso }
        },
        now: () => real + offset,
      })
      const jumps = random.int(1, 3)
      const events: Array<{ at: number; offset: number }> = []
      let at = real + random.int(10, 90) * minute
      for (let jump = 0; jump < jumps; jump += 1) {
        events.push({ at, offset: random.pick([1, -1]) * random.pick([10 * minute, 2 * hour, 26 * hour, 3 * 24 * hour]) })
        at += random.int(20, 240) * minute
      }
      const correctedAt = at
      events.push({ at: correctedAt, offset: 0 })
      const end = correctedAt + 6 * hour
      while (real < end) {
        offset = events.filter((event) => event.at <= real).at(-1)?.offset ?? 0
        await service.tick()
        real += trackerMirrorTickMs
      }

      const context = `jumps ${events.map((event) => `${event.offset / minute} min @ +${(event.at - Date.parse('2026-09-27T10:00:00Z')) / minute} min`).join(', ')}`
      // A clock ahead by no more than the longest wait the poller sets itself looks like a backoff.
      const slack = Math.min(Math.max(0, ...events.map((event) => event.offset)), trackerMirrorMaxBackoffMs + trackerMirrorPollIntervalMs)
      const after = polls.filter((poll) => poll.at >= correctedAt)
      expect(after.length, context).toBeGreaterThan(0)
      const gaps = [correctedAt, ...after.map((poll) => poll.at), end].map((time, index, all) => (index === 0 ? 0 : time - (all[index - 1] as number))).slice(1)
      expect(Math.max(...gaps), `longest wait between polls after the correction (${context})`).toBeLessThanOrEqual(trackerMirrorPollIntervalMs + trackerMirrorTickMs + slack)
      const fulls = [correctedAt, ...after.filter((poll) => poll.full).map((poll) => poll.at), end]
      const fullGaps = fulls.map((time, index) => (index === 0 ? 0 : time - (fulls[index - 1] as number))).slice(1)
      expect(Math.max(...fullGaps), `longest wait between full listings after the correction (${context})`).toBeLessThanOrEqual(trackerMirrorFullSyncEveryMs + trackerMirrorPollIntervalMs + trackerMirrorTickMs + slack)
    })
  }, chaosTestTimeout(120_000))

  it('a nextRunAt stamped by a clock a day ahead is due at once after the correction (minimized: seed 1)', () => {
    const now = Date.parse('2026-09-27T12:00:00Z')
    expect(trackerMirrorPollDue({ failures: 0, nextRunAt: now + 26 * hour }, now)).toBe(true)
    // An ordinary wait or backoff is kept.
    expect(trackerMirrorPollDue({ failures: 0, nextRunAt: now + 4 * minute }, now)).toBe(false)
    expect(trackerMirrorPollDue({ failures: 5, nextRunAt: now + 59 * minute }, now)).toBe(false)
    // So is a tracker's own long Retry-After.
    const rateLimited = { failures: 1, nextRunAt: now + 3 * hour, lastSummary: { linkId: 'mirror_skew', startedAt: '', finishedAt: '', full: false, counts: emptyMirrorRunCounts(), openConflicts: 0, itemErrors: [], retryAfterMs: 3 * hour } }
    expect(trackerMirrorPollDue(rateLimited, now)).toBe(false)
  })
})
