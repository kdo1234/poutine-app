import { recordWithDefaults } from '../domain/newRecord'
/**
 * Clock-skew chaos for the routine (src/services/routineService.ts over
 * src/domain/routineDue.ts): the running device's clock jumps ahead or behind
 * by minutes to days for a while, then is corrected (NTP, the user fixing the
 * date, "Runs on" moving to a device whose clock differs). The routine's
 * The run records' slots are synced data stamped by whichever clock ran them.
 *
 * - Safety: no cron slot is ever run twice (its report id is the slot).
 * - Liveness: once the clock is right again, every slot from a day after the
 *   correction on gets its run record — a run stamped by a clock that was ahead
 *   must not silence the routine until real time catches up with it.
 */
import { describe, expect, it } from 'vitest'
import { nextCronRun, parseCronExpression } from '../domain/cron'
import { routineRunReportId } from '../domain/routineCreation'
import type { ReportRecord, RoutineRecord } from '../domain/types'
import { chaosTestTimeout, forEachChaosSeed } from '../test/chaosTesting'
import { createRoutineService } from './routineService'
import { noRecurringChains } from '../test/routineVaultHarness'

const minute = 60_000

/** The newest run occurrence not after `notAfter` (as the read-model loader answers). */
function newestOccurrence(occurrences: readonly string[], notAfter: Date): string | undefined {
  return occurrences.filter((occurrence) => occurrence && Date.parse(occurrence) <= notAfter.getTime()).sort().at(-1)
}
const hour = 60 * minute
const day = 24 * hour

describe('routine under clock skew (chaos)', () => {
  it('never runs a slot twice, and runs every slot once the clock is right again', async () => {
    await forEachChaosSeed('routine.clockSkew', { seeds: [1, 2, 3, 4, 5, 6, 7, 8] }, async (random) => {
      const cron = random.pick(['0 8 * * *', '0 * * * *', '*/30 * * * *', '15 9,17 * * 1-5'])
      const skew = random.pick([1, -1]) * random.pick([45 * minute, 2 * hour, 1 * day, 2 * day, 3 * day])
      const skewFor = random.int(3 * hour, 36 * hour)
      const start = new Date(2026, 8, 21, 0, 0).getTime()
      let real = start
      let offset = 0
      const routine: RoutineRecord = recordWithDefaults('routine', {
        id: 'routine_skew01',
        name: 'Skewed briefing',
        cron,
        enabled: true,
        actionType: 'prompt',
        prompt: 'Summarize.',
        runsOnDeviceId: 'device_skew',
        // Turned on when it was created (the baseline before its first run).
        enabledAt: new Date(start - day).toISOString(),
        createdAt: new Date(start - day).toISOString(),
        updatedAt: new Date(start - day).toISOString(),
        pinned: false,
        archived: false,
      })
      const runsPerReport = new Map<string, number>()
      const occurrences: string[] = []
      const service = createRoutineService({
        acquireRunLease: async () => true,
        localDeviceId: () => 'device_skew',
        loadRoutines: () => [{ ...routine }],
        readRoutine: async () => routine,
        lastRunOccurrence: (_id, notAfter) => newestOccurrence(occurrences, notAfter),
        ...noRecurringChains,
        saveObject: async (kind, object) => {
          if (kind !== 'report') return
          runsPerReport.set(object.id, (runsPerReport.get(object.id) ?? 0) + 1)
          occurrences.push((object as ReportRecord).occurrence ?? '')
        },
        patchObject: async () => undefined,
        hasRunReport: (_routineId, reportId) => runsPerReport.has(reportId),
        runModel: async () => ({ content: 'ok' }),
        defaultModel: () => ({ provider: 'ollama', model: 'test' }),
        publishJobs: () => undefined,
        now: () => new Date(real + offset),
      })

      const skewFrom = start + day
      const correctedAt = skewFrom + skewFor
      const end = correctedAt + 3 * day
      while (real < end) {
        offset = real >= skewFrom && real < correctedAt ? skew : 0
        await service.tick()
        real += random.int(1, 15) * minute
      }

      const context = `cron ${cron}, skew ${skew / hour} h for ${(skewFor / hour).toFixed(1)} h`
      for (const [id, runs] of runsPerReport) expect(runs, `${id} ran ${runs} times (${context})`).toBe(1)
      const parsed = parseCronExpression(cron)
      const missed: string[] = []
      for (let slot = nextCronRun(parsed, new Date(correctedAt + day)); slot && slot.getTime() < end - 20 * minute; slot = nextCronRun(parsed, slot)) {
        const id = routineRunReportId(routine.id, slot)
        if (!runsPerReport.has(id)) missed.push(id)
      }
      expect(missed, `slots never run after the clock was corrected (${context})`).toEqual([])
    })
  }, chaosTestTimeout(120_000))

  it('a run record from a clock that was days ahead does not silence a daily routine', async () => {
    // Minimized from the campaign: the Mac ran the 08:00 briefing while its clock was
    // three days ahead (so as the 25th's), then NTP fixed the clock on the 22nd.
    const routine: RoutineRecord = recordWithDefaults('routine', {
      id: 'routine_skew02', name: 'Briefing', cron: '0 8 * * *', enabled: true, actionType: 'prompt', prompt: 'x',
      runsOnDeviceId: 'device_skew',
      createdAt: new Date(2026, 8, 1).toISOString(), updatedAt: new Date(2026, 8, 1).toISOString(), pinned: false, archived: false,
    })
    const earlyRun = routineRunReportId('routine_skew02', new Date(2026, 8, 25, 8, 0))
    const reports: string[] = [earlyRun]
    const occurrences = [new Date(2026, 8, 25, 8, 0).toISOString()]
    let now = new Date(2026, 8, 22, 9, 0)
    const service = createRoutineService({
      acquireRunLease: async () => true,
      localDeviceId: () => 'device_skew',
      loadRoutines: () => [{ ...routine }],
      readRoutine: async () => routine,
      lastRunOccurrence: (_id, notAfter) => newestOccurrence(occurrences, notAfter),
      ...noRecurringChains,
      saveObject: async (kind, object) => {
        if (kind !== 'report') return
        reports.push((object as ReportRecord).id)
        occurrences.push((object as ReportRecord).occurrence ?? '')
      },
      patchObject: async () => undefined,
      hasRunReport: (_routineId, reportId) => reports.includes(reportId),
      runModel: async () => ({ content: 'ok' }),
      defaultModel: () => ({ provider: 'ollama', model: 'test' }),
      publishJobs: () => undefined,
      now: () => now,
    })
    // The first tick after NTP fixed the clock, an hour after the 22nd's slot (no catch-up of it).
    await service.tick()
    for (const date of [23, 24, 25, 26]) {
      now = new Date(2026, 8, date, 8, 1)
      await service.tick()
    }
    // The 23rd and 24th run; the 25th already ran (early, on the wrong clock) and does not run again.
    expect(reports).toEqual([earlyRun, ...[23, 24, 26].map((date) => routineRunReportId('routine_skew02', new Date(2026, 8, date, 8, 0)))])
  })
})
