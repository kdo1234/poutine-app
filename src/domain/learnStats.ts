import { addDaysToDateKey } from './dateKeys'

export type DueForecastDay = { date: string; count: number }
export type StabilityBucket = { label: string; count: number }

type ForecastRow = { dueDate?: string; suspended?: boolean; buriedUntil?: string }
type StabilityRow = { fsrsStability?: number }

/** Cards due on each of the next `days` local days, buried and suspended left out. */
export function dueForecast(rows: readonly ForecastRow[], todayKey: string, days = 30): DueForecastDay[] {
  return Array.from({ length: days }, (_, index) => {
    const date = addDaysToDateKey(todayKey, index)
    const count = rows.filter((row) => {
      if (row.suspended || row.dueDate !== date) return false
      return !row.buriedUntil || row.buriedUntil <= todayKey
    }).length
    return { date, count }
  })
}

const stabilityBands: { label: string; min: number; max: number }[] = [
  { label: 'Under 1 day', min: 0, max: 1 },
  { label: '1–7 days', min: 1, max: 7 },
  { label: '7–21 days', min: 7, max: 21 },
  { label: '21–90 days', min: 21, max: 90 },
  { label: '90 days and more', min: 90, max: Number.POSITIVE_INFINITY },
]

/** FSRS stability histogram. A card with no stability yet counts as under 1 day. */
export function stabilityDistribution(rows: readonly StabilityRow[]): StabilityBucket[] {
  return stabilityBands.map((band) => ({
    label: band.label,
    count: rows.filter((row) => {
      const stability = row.fsrsStability ?? 0
      return stability >= band.min && stability < band.max
    }).length,
  }))
}

/** True retention against the default target (0.90) until the B3 setting has a reader. */
export function retentionPercent(correct: number, answers: number, target = 0.9): { actual: number | null; targetPercent: number } {
  return {
    actual: answers > 0 ? Math.round((correct / answers) * 100) : null,
    targetPercent: Math.round(target * 100),
  }
}
