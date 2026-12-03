import { isValidCronExpression, nextCronRun, parseCronExpression, previousCronRun } from './cron'
import type { RoutineRecord } from './types'

/**
 * The missed-run policy of a routine (K2 "run once on wake", refined by sweep
 * 27 D1/D2). The baseline is the newer of the routine's newest run record's occurrence and its
 * `enabledAt` (stamped by the On toggle and by creating it on): turning a routine on never
 * back-fills, and a run counts from the slot it ran, never from when it finished.
 *
 * Each tick looks at the LATEST occurrence at or before now:
 * - at or before the baseline: nothing is due;
 * - at most 2 minutes ago: the on-time run (trigger `scheduled`);
 * - older (the Mac slept, the app was closed): ONE catch-up run of that latest slot (trigger
 *   `catch-up`), or, when the next occurrence is 60 minutes away or less (half the period for
 *   periods under 2 hours), a run record with status `skipped` ("next run soon"), so a wake at
 *   4:59 gives exactly one 5:00 run. With no baseline at all only the on-time run happens.
 */
export type RoutineDueInput = Pick<RoutineRecord, 'cron' | 'enabled' | 'enabledAt' | 'invalidFields'> & Partial<Pick<RoutineRecord, 'missedRun'>>

export type RoutineRunDecision =
  | { action: 'run'; trigger: 'scheduled' | 'catch-up'; occurrence: Date }
  | { action: 'skip'; trigger: 'catch-up'; occurrence: Date; reason: string }

/** An occurrence this close to now is run on time; older ones are catch-ups. */
const routineOnTimeWindowMs = 2 * 60_000
/** A catch-up is skipped when the next run is at most this far away (periods of 2 hours or more). */
const routineCatchUpSkipWithinMs = 60 * 60_000
const routineSkippedNextRunSoonReason = 'next run soon'
/** The skipped record's reason when the routine's "If the device that runs it was asleep" is Skip (K2). */
const routineSkippedByPolicyReason = 'set to skip missed runs'

/**
 * A run record or enabledAt is synced and was stamped by whichever clock wrote it. One more
 * than this far ahead of now came from a clock that was wrong (ahead, then corrected; or "Runs
 * on" moved to a device whose clock is behind): it is not used, so it never silences the
 * routine until real time catches up with it.
 */
export const routineFutureBaselineToleranceMs = 5 * 60_000

function parsedInstant(value: string | undefined): Date | null | 'invalid' {
  const raw = value?.trim()
  if (!raw) return null
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? 'invalid' : parsed
}

/**
 * The routine's catch-up baseline: the newer valid value of `lastRunOccurrence` (its newest
 * run record's occurrence) and `enabledAt`, leaving out one from a clock that was ahead; null
 * when neither holds one.
 */
export function routineDueBaseline(routine: Pick<RoutineRecord, 'enabledAt'>, lastRunOccurrence: string | undefined, now: Date): Date | null {
  const candidates = [parsedInstant(lastRunOccurrence), parsedInstant(routine.enabledAt)]
    .filter((value): value is Date => value instanceof Date && value.getTime() - now.getTime() <= routineFutureBaselineToleranceMs)
  return candidates.length ? new Date(Math.max(...candidates.map((value) => value.getTime()))) : null
}

/** A visible message for an `enabledAt` that is not a time (FR28: never a silent "never runs"), or ''. */
export function routineBaselineProblem(routine: Pick<RoutineRecord, 'enabledAt'>): string {
  return parsedInstant(routine.enabledAt) === 'invalid'
    ? `Its turned-on time (${routine.enabledAt}) is not a valid time, so missed runs are not caught up. Turn the routine off and on again to fix it.`
    : ''
}

/** A routine runs only with a When that is valid and was not read out of shape (an empty When in a file reads as the default, which must not run unattended). */
function cronUsable(routine: Pick<RoutineRecord, 'cron' | 'invalidFields'>): boolean {
  const invalid = routine.invalidFields
  return !invalid?.cron && !invalid?.writeApproval && !invalid?.missedRun && isValidCronExpression(routine.cron)
}

/** What this tick does about the routine: run it (on time or catch-up), record a skipped catch-up, or nothing (null). `timeZone` is the runner's zone; omitted, the process zone. */
export function routineRunDecision(routine: RoutineDueInput, lastRunOccurrence: string | undefined, now: Date, timeZone?: string): RoutineRunDecision | null {
  if (!routine.enabled || !cronUsable(routine)) return null
  const cron = parseCronExpression(routine.cron)
  const latest = previousCronRun(cron, now, timeZone)
  if (!latest) return null
  const baseline = routineDueBaseline(routine, lastRunOccurrence, now)
  if (baseline && latest.getTime() <= baseline.getTime()) return null
  if (now.getTime() - latest.getTime() <= routineOnTimeWindowMs) return { action: 'run', trigger: 'scheduled', occurrence: latest }
  if (!baseline) return null
  if (routine.missedRun === 'skip') return { action: 'skip', trigger: 'catch-up', occurrence: latest, reason: routineSkippedByPolicyReason }
  const next = nextCronRun(cron, now, timeZone)
  const afterLatest = nextCronRun(cron, latest, timeZone)
  const periodMs = afterLatest ? afterLatest.getTime() - latest.getTime() : Infinity
  const skipWithinMs = periodMs < 2 * routineCatchUpSkipWithinMs ? periodMs / 2 : routineCatchUpSkipWithinMs
  if (next && next.getTime() - now.getTime() <= skipWithinMs) {
    return { action: 'skip', trigger: 'catch-up', occurrence: latest, reason: routineSkippedNextRunSoonReason }
  }
  return { action: 'run', trigger: 'catch-up', occurrence: latest }
}

/** Derived next-run instant (never stored on the object). */
export function routineNextRunAt(routine: Pick<RoutineRecord, 'cron' | 'enabled' | 'invalidFields'>, now: Date): Date | null {
  if (!routine.enabled || !cronUsable(routine)) return null
  return nextCronRun(parseCronExpression(routine.cron), now)
}
