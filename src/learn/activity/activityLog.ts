/**
 * Pure rules for Learn's daily activity (heatmap, daily streak, daily goal). Each device writes one
 * `learnday` object per Learn day (LR13: it starts at 4, `learnDayKey`); these functions sum devices per day and derive everything else.
 * Dates are local `YYYY-MM-DD` keys, the same keys card scheduling uses.
 */
import { daysBetween } from '../../domain/dateDisplay'
import { addDaysToDateKey } from '../../domain/dateKeys'

export interface DayCounts {
  answers: number
  correct: number
  pages: number
  solved: number
}

export const EMPTY_DAY: DayCounts = { answers: 0, correct: 0, pages: 0, solved: 0 }

/** Points for one day: finishing a page or solving an exercise is worth 3 answers. */
export function dayPoints(counts: DayCounts): number {
  return counts.pages * 3 + counts.solved * 3 + counts.answers
}

/** The default daily goal, in points: e.g. one page and seven review answers. */
export const DAILY_GOAL_POINTS = 10

export function addCounts(a: DayCounts, b: Partial<DayCounts>): DayCounts {
  return {
    answers: a.answers + (b.answers ?? 0),
    correct: a.correct + (b.correct ?? 0),
    pages: a.pages + (b.pages ?? 0),
    solved: a.solved + (b.solved ?? 0),
  }
}

export interface LearnDayRowLike {
  date?: string
  answers?: number | string
  correct?: number | string
  pages?: number | string
  solved?: number | string
}

const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** One day row's counts (a missing, negative or non-numeric count is 0). */
export function dayCountsOf(row: LearnDayRowLike): DayCounts {
  return { answers: num(row.answers), correct: num(row.correct), pages: num(row.pages), solved: num(row.solved) }
}

/** Sums every device's rows into one `DayCounts` per date. */
export function countsByDate(rows: readonly LearnDayRowLike[]): Map<string, DayCounts> {
  const byDate = new Map<string, DayCounts>()
  for (const row of rows) {
    if (!row.date || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue
    byDate.set(row.date, addCounts(byDate.get(row.date) ?? EMPTY_DAY, dayCountsOf(row)))
  }
  return byDate
}


/** 0 = Sunday … 6 = Saturday, for a `YYYY-MM-DD` key. */
export function weekdayOf(key: string): number {
  const [y = 0, m = 1, d = 0] = key.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

export interface DailyStreak {
  /** Active days in the current run (rest days don't count, but don't break it). */
  current: number
  longest: number
  /** Whether a rest day was used in the last 7 days, so missing another day ends the run. */
  restUsedRecently: boolean
  /** Whether today already counts. */
  activeToday: boolean
}

/**
 * The daily streak with one forgiving rest day per 7 days: a single missed day keeps the run alive
 * if no other rest day was taken in the 6 days before it; two missed days in a row, or a second
 * miss within a week, end it. Today never breaks the run (the day isn't over).
 */
export function dailyStreak(activeDates: ReadonlySet<string>, todayKey: string): DailyStreak {
  const activeToday = activeDates.has(todayKey)
  const runEndingAt = (endKey: string): { length: number; lastRestKey: string | null } => {
    let length = 0
    let lastRestKey: string | null = null
    let restBefore: string | null = null
    let key = endKey
    for (let guard = 0; guard < 3700; guard += 1) {
      if (activeDates.has(key)) {
        length += 1
      } else {
        const previousMissed = lastRestKey === addDaysToDateKey(key, 1)
        if (previousMissed) {
          // Two misses in a row: the run ended before that rest day, so it wasn't a rest after all.
          lastRestKey = restBefore
          break
        }
        const restTooSoon = lastRestKey !== null && daysBetween(key, lastRestKey) < 7
        if (restTooSoon || length === 0) break
        restBefore = lastRestKey
        lastRestKey = key
      }
      key = addDaysToDateKey(key, -1)
    }
    return { length, lastRestKey }
  }
  const start = activeToday ? todayKey : addDaysToDateKey(todayKey, -1)
  const run = runEndingAt(start)
  const restUsedRecently = run.lastRestKey !== null && daysBetween(run.lastRestKey, todayKey) < 7
  // Longest: the best run ending on any active day.
  let longest = run.length
  for (const key of activeDates) {
    if (activeDates.has(addDaysToDateKey(key, 1))) continue // not the end of a run
    longest = Math.max(longest, runEndingAt(key).length)
  }
  return { current: run.length, longest, restUsedRecently, activeToday }
}

/** Heat level 0–4 for a day's points (0 = nothing). */
export function heatLevel(points: number): 0 | 1 | 2 | 3 | 4 {
  if (points <= 0) return 0
  if (points < 5) return 1
  if (points < 10) return 2
  if (points < 20) return 3
  return 4
}

export interface HeatmapCell {
  date: string
  points: number
  level: 0 | 1 | 2 | 3 | 4
  /** After today: drawn empty, not counted. */
  future: boolean
}

/**
 * The GitHub-style grid: `weeks` columns, each Sunday → Saturday, ending with the week that holds
 * today. Returns columns of 7 cells.
 */
export function heatmapColumns(byDate: ReadonlyMap<string, DayCounts>, todayKey: string, weeks: number): HeatmapCell[][] {
  const lastSaturday = addDaysToDateKey(todayKey, 6 - weekdayOf(todayKey))
  const firstSunday = addDaysToDateKey(lastSaturday, -(weeks * 7 - 1))
  const columns: HeatmapCell[][] = []
  for (let w = 0; w < weeks; w += 1) {
    const column: HeatmapCell[] = []
    for (let d = 0; d < 7; d += 1) {
      const date = addDaysToDateKey(firstSunday, w * 7 + d)
      const points = dayPoints(byDate.get(date) ?? EMPTY_DAY)
      const future = date > todayKey
      column.push({ date, points: future ? 0 : points, level: future ? 0 : heatLevel(points), future })
    }
    columns.push(column)
  }
  return columns
}

/**
 * Keyboard day navigation in the heatmap (columns are weeks, rows are weekdays): Up/Down move one
 * day, Left/Right one week, Home/End jump to the first day shown and to today. The result stays
 * within `firstKey`…`todayKey`; `null` means the key does not navigate.
 */
export function heatmapKeyTarget(key: string, selectedKey: string, firstKey: string, todayKey: string): string | null {
  const steps: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }
  let next: string
  if (key === 'Home') next = firstKey
  else if (key === 'End') next = todayKey
  else if (steps[key] !== undefined) next = addDaysToDateKey(selectedKey, steps[key])
  else return null
  return next < firstKey ? firstKey : next > todayKey ? todayKey : next
}

/** Days with any activity at all. */
export function activeDateSet(byDate: ReadonlyMap<string, DayCounts>): Set<string> {
  return new Set([...byDate].filter(([, counts]) => dayPoints(counts) > 0).map(([date]) => date))
}
