/** PERF-1: what config/journey-budgets.json holds, and how a run is held to it. */
export type JourneyResults = Record<string, { p50: number; p95: number; samples: number }>

export type JourneyBudgets = {
  /** The vault size the limits were set at. */
  objects: number
  /** What each journey should take on any system, in milliseconds at p95. A goal, not a gate. */
  targetsMs: Record<string, number>
  /** What a run fails over, per system, set from that system's own recorded run. */
  limitsMs: Partial<Record<string, Record<string, number>>>
}

export function budgetProblems(budgets: JourneyBudgets, platform: string, objects: number, results: JourneyResults): string[] {
  if (objects !== budgets.objects) return [`the limits are for ${budgets.objects} objects, and this run had ${objects}: record it instead (POUTINE_JOURNEY_RECORD=1)`]
  const limits = budgets.limitsMs[platform]
  if (!limits) return [`${platform} has no limits yet: record a run on an idle computer and set them in config/journey-budgets.json (docs/performance.md)`]
  return Object.entries(limits).flatMap(([journey, limit]) => {
    const measured = results[journey]
    if (!measured) return [`"${journey}" has a limit and was not measured`]
    // A p95 that is not a number (no samples) fails as well.
    return measured.p95 <= limit ? [] : [`"${journey}" took ${measured.p95} ms at p95; its limit on ${platform} is ${limit} ms`]
  })
}
