import { clamp } from './clamp'
import { seededRandom } from './seededRandom'

/**
 * FSRS-5 (Free Spaced Repetition Scheduler) — the memory model Anki adopted
 * in 2023, here with its published default parameters (PLAN.md §14.2 M6,
 * docs/learn-module-design.md §11.1).
 *
 * Pure, deterministic, dependency-free. Scheduling is day-based, like the
 * rest of Poutine's review (`YYYY-MM-DD` due dates): there are no intraday
 * learning steps, every review schedules at least one day out, and a review
 * on the same day as the previous one uses FSRS-5's short-term stability
 * formula. This matches the reference implementation (fsrs-rs `model.rs`
 * `step`) for integer elapsed days.
 *
 * The model keeps two numbers per card:
 * - stability S: days until recall probability falls to 90%;
 * - difficulty D: 1 (easy) … 10 (hard).
 *
 * Formulas (w = the 19 weights below, G = rating 1..4 for Again/Hard/Good/Easy):
 * - forgetting curve   R(t, S) = (1 + FACTOR·t/S)^DECAY, DECAY = −0.5, FACTOR = 0.9^(1/DECAY) − 1 = 19/81
 * - interval           I(S) = S/FACTOR · (r^(1/DECAY) − 1)  (= S at r = 0.9), rounded, ≥ 1 day
 * - first review       S₀(G) = weight(w, G−1);  D₀(G) = w4 − e^(w5·(G−1)) + 1
 * - difficulty         D′ = D − w6·(G−3)·(10−D)/9, then mean-reverted: w7·D₀(4) + (1−w7)·D′, clamped to [1, 10]
 * - success (G ≥ 2)    S′ = S·(e^w8·(11−D)·S^−w9·(e^(w10·(1−R)) − 1)·[w15 if Hard]·[w16 if Easy] + 1)
 * - lapse (G = 1)      S′ = min(w11·D^−w12·((S+1)^w13 − 1)·e^(w14·(1−R)),  S / e^(w17·w18))
 * - same day (t = 0)   S′ = S·e^(w17·(G − 3 + w18))
 *
 * Reference values for the tests come from `scripts/fsrs-reference-values.py`,
 * an independent transcription of the same published formulas.
 */

/** FSRS-5 default parameters (fsrs-rs / py-fsrs 5.x `DEFAULT_PARAMETERS`, Anki 24.11). */
export const fsrs5DefaultWeights: readonly number[] = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
  1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
]

export const FSRS_DECAY = -0.5
/** 0.9^(1/DECAY) − 1 = 19/81: makes R(S, S) = 0.9, i.e. stability is the 90%-recall interval. */
export const FSRS_FACTOR = 0.9 ** (1 / FSRS_DECAY) - 1
const FSRS_DEFAULT_RETENTION = 0.9
const FSRS_MIN_STABILITY = 0.01
const FSRS_MAX_STABILITY = 36500
const FSRS_MAX_INTERVAL_DAYS = 36500

/** 1 = Again, 2 = Hard, 3 = Good, 4 = Easy. */
export type FsrsRating = 1 | 2 | 3 | 4

/**
 * Stored per card (`fsrsState`): `new` before the first FSRS review,
 * `learning` after a first-ever Again, `review` after any pass, and
 * `relearning` after a lapse of a card already in review.
 */
export type FsrsCardState = 'new' | 'learning' | 'review' | 'relearning'

export const fsrsCardStates: readonly FsrsCardState[] = ['new', 'learning', 'review', 'relearning']

export interface FsrsMemory {
  stability: number
  difficulty: number
}

/** Probability of recall after `elapsedDays` for a memory of the given stability. */
export function fsrsRetrievability(elapsedDays: number, stability: number): number {
  if (!(stability > 0)) return 0
  return (1 + FSRS_FACTOR * Math.max(0, elapsedDays) / stability) ** FSRS_DECAY
}

/** Weight `index` of a parameter set; a set that is too short falls back to the default weight at that index. */
function weight(w: readonly number[], index: number): number {
  return w[index] ?? fsrs5DefaultWeights[index] ?? 0
}

export function fsrsInitialStability(rating: FsrsRating, w: readonly number[] = fsrs5DefaultWeights): number {
  return clamp(weight(w, rating - 1), FSRS_MIN_STABILITY, FSRS_MAX_STABILITY)
}

/** D₀(G) = w4 − e^(w5·(G−1)) + 1 (unclamped; `fsrsNextMemory` clamps it for a first review). */
export function fsrsInitialDifficulty(rating: FsrsRating, w: readonly number[] = fsrs5DefaultWeights): number {
  return weight(w, 4) - Math.exp(weight(w, 5) * (rating - 1)) + 1
}

export function fsrsNextDifficulty(difficulty: number, rating: FsrsRating, w: readonly number[] = fsrs5DefaultWeights): number {
  const delta = -weight(w, 6) * (rating - 3)
  const damped = difficulty + (delta * (10 - difficulty)) / 9
  const reverted = weight(w, 7) * fsrsInitialDifficulty(4, w) + (1 - weight(w, 7)) * damped
  return clamp(reverted, 1, 10)
}

export function fsrsStabilityAfterSuccess(
  stability: number,
  difficulty: number,
  retrievability: number,
  rating: Exclude<FsrsRating, 1>,
  w: readonly number[] = fsrs5DefaultWeights,
): number {
  const hardPenalty = rating === 2 ? weight(w, 15) : 1
  const easyBonus = rating === 4 ? weight(w, 16) : 1
  return stability * (
    Math.exp(weight(w, 8)) * (11 - difficulty) * stability ** -weight(w, 9) * (Math.exp(weight(w, 10) * (1 - retrievability)) - 1) * hardPenalty * easyBonus + 1
  )
}

export function fsrsStabilityAfterFailure(
  stability: number,
  difficulty: number,
  retrievability: number,
  w: readonly number[] = fsrs5DefaultWeights,
): number {
  const longTerm = weight(w, 11) * difficulty ** -weight(w, 12) * ((stability + 1) ** weight(w, 13) - 1) * Math.exp(weight(w, 14) * (1 - retrievability))
  const shortTermFloor = stability / Math.exp(weight(w, 17) * weight(w, 18))
  return Math.min(longTerm, shortTermFloor)
}

/** FSRS-5 short-term stability, used when a card is reviewed again on the same day. */
function fsrsShortTermStability(stability: number, rating: FsrsRating, w: readonly number[] = fsrs5DefaultWeights): number {
  return stability * Math.exp(weight(w, 17) * (rating - 3 + weight(w, 18)))
}

/**
 * One review. `previous` is null for a card's first FSRS review;
 * `elapsedDays` is whole days since the previous review (0 = same day).
 */
export function fsrsNextMemory(
  previous: FsrsMemory | null,
  rating: FsrsRating,
  elapsedDays: number,
  w: readonly number[] = fsrs5DefaultWeights,
): FsrsMemory {
  if (!previous) {
    return { stability: fsrsInitialStability(rating, w), difficulty: clamp(fsrsInitialDifficulty(rating, w), 1, 10) }
  }
  const { stability, difficulty } = previous
  const t = Math.max(0, Math.round(elapsedDays))
  let next: number
  if (t === 0) {
    next = fsrsShortTermStability(stability, rating, w)
  } else {
    const r = fsrsRetrievability(t, stability)
    next = rating === 1
      ? fsrsStabilityAfterFailure(stability, difficulty, r, w)
      : fsrsStabilityAfterSuccess(stability, difficulty, r, rating, w)
  }
  return {
    stability: clamp(next, FSRS_MIN_STABILITY, FSRS_MAX_STABILITY),
    difficulty: fsrsNextDifficulty(difficulty, rating, w),
  }
}

/** Whole-day interval at which recall is expected to fall to `desiredRetention` (≥ 1 day). */
export function fsrsNextIntervalDays(
  stability: number,
  desiredRetention = FSRS_DEFAULT_RETENTION,
  maxIntervalDays = FSRS_MAX_INTERVAL_DAYS,
): number {
  const raw = (stability / FSRS_FACTOR) * (desiredRetention ** (1 / FSRS_DECAY) - 1)
  return clamp(Math.round(raw), 1, maxIntervalDays)
}

/** The next memory and whole-day interval of each rating, from one memory and elapsed time. */
export type FsrsGradeOutcomes = Record<FsrsRating, { memory: FsrsMemory; intervalDays: number }>

/** py-fsrs fuzz ranges: below 2.5 days the interval is not fuzzed. */
const fsrsFuzzRanges = [
  { start: 2.5, end: 7, factor: 0.15 },
  { start: 7, end: 20, factor: 0.1 },
  { start: 20, end: Number.POSITIVE_INFINITY, factor: 0.05 },
] as const

/** Inclusive py-fsrs fuzz bounds for an interval that is already at least 2.5 days. */
function fsrsFuzzRange(interval: number, elapsedDays: number, maxIntervalDays = FSRS_MAX_INTERVAL_DAYS): { min: number; max: number } {
  let delta = 1
  for (const range of fsrsFuzzRanges) {
    delta += range.factor * Math.max(Math.min(interval, range.end) - range.start, 0)
  }
  let min = Math.max(2, Math.round(interval - delta))
  const max = Math.min(maxIntervalDays, Math.round(interval + delta))
  if (interval > elapsedDays) min = Math.max(min, Math.round(elapsedDays) + 1)
  return { min: Math.min(min, max), max }
}

function fuzzInterval(interval: number, elapsedDays: number, seed: number, maxIntervalDays: number): number {
  if (interval < 2.5) return interval
  const range = fsrsFuzzRange(interval, elapsedDays, maxIntervalDays)
  if (range.min >= range.max) return range.min
  return seededRandom(seed).int(range.min, range.max)
}

/**
 * Every rating's next memory and interval. When `fuzz` is enabled (a card in review whose
 * interval is at least 2.5 days), each interval is fuzzed with one seed inside the py-fsrs
 * ranges, and only then Hard < Good < Easy is applied: hard = min(hard, good),
 * good = max(good, hard + 1), easy = max(easy, good + 1). A review and its preview share this.
 */
export function fsrsGradeOutcomes(
  previous: FsrsMemory | null,
  elapsedDays: number,
  w: readonly number[] = fsrs5DefaultWeights,
  maxIntervalDays = FSRS_MAX_INTERVAL_DAYS,
  fuzz?: { enabled: boolean; seed: number },
): FsrsGradeOutcomes {
  const outcome = (rating: FsrsRating) => {
    const memory = fsrsNextMemory(previous, rating, elapsedDays, w)
    const scheduled = fsrsNextIntervalDays(memory.stability, FSRS_DEFAULT_RETENTION, maxIntervalDays)
    const intervalDays = fuzz?.enabled ? fuzzInterval(scheduled, elapsedDays, fuzz.seed, maxIntervalDays) : scheduled
    return { memory, intervalDays }
  }
  const again = outcome(1)
  const hard = outcome(2)
  const good = outcome(3)
  const easy = outcome(4)
  const hardDays = Math.min(hard.intervalDays, good.intervalDays)
  const goodDays = Math.min(maxIntervalDays, Math.max(good.intervalDays, hardDays + 1))
  const easyDays = Math.min(maxIntervalDays, Math.max(easy.intervalDays, goodDays + 1))
  return {
    1: again,
    2: { ...hard, intervalDays: hardDays },
    3: { ...good, intervalDays: goodDays },
    4: { ...easy, intervalDays: easyDays },
  }
}

/**
 * A memory read from a card file, within the model's range: difficulty in [1, 10] and stability
 * in [FSRS_MIN_STABILITY, FSRS_MAX_STABILITY]. A file edited by hand or by another tool can hold
 * anything (difficulty 99 would make Again schedule later than Easy); null when either number
 * is not a positive finite value.
 */
export function fsrsMemoryFromStored(stability: number | undefined, difficulty: number | undefined): FsrsMemory | null {
  if (stability === undefined || difficulty === undefined) return null
  if (!(Number.isFinite(stability) && stability > 0 && Number.isFinite(difficulty) && difficulty > 0)) return null
  return {
    stability: clamp(stability, FSRS_MIN_STABILITY, FSRS_MAX_STABILITY),
    difficulty: clamp(difficulty, 1, 10),
  }
}
