import { freshSeed, seededRandom, type SeededRandom } from '../domain/seededRandom'

/**
 * Shared settings for the seeded chaos / fault-injection tests (`*.chaos.test.ts`
 * and the chaos cases inside ordinary test files).
 *
 * - `npm test` runs each chaos case over its fixed seeds: the failing seeds of bugs
 *   the campaign found (kept forever as regression cases) plus a few more. Fast and
 *   deterministic: a given seed always injects the same fault at the same point.
 * - `npm run test:chaos` (nightly) sets POUTINE_CHAOS_DEEP=1: every case also runs
 *   over many fresh random seeds (POUTINE_CHAOS_SEEDS, default 60 per case).
 * - Every case prints its seeds. To replay one, run the file with
 *   POUTINE_CHAOS_SEED=<seed> (only that seed runs).
 */
const chaosDeep = process.env.POUTINE_CHAOS_DEEP === '1'

function envInteger(name: string): number | undefined {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isInteger(value) ? value : undefined
}

/** Vitest timeout for a chaos case: generous in the fast suite, an hour when deep. */
export function chaosTestTimeout(fastMs = 60_000) {
  return chaosDeep ? 3_600_000 : fastMs
}

export type ChaosSeedOptions = {
  /** Seeds that always run: failing seeds of fixed bugs plus hand-picked coverage. */
  seeds: readonly number[]
  /** Fresh random seeds added under POUTINE_CHAOS_DEEP=1 (default POUTINE_CHAOS_SEEDS or 60). */
  deepSeeds?: number
}

/** The seeds a chaos case runs: the fixed ones, plus fresh ones when deep, or just POUTINE_CHAOS_SEED. */
export function chaosSeeds(name: string, options: ChaosSeedOptions): number[] {
  const replay = envInteger('POUTINE_CHAOS_SEED')
  const seeds = replay !== undefined
    ? [replay]
    : [...options.seeds, ...(chaosDeep ? Array.from({ length: envInteger('POUTINE_CHAOS_SEEDS') ?? options.deepSeeds ?? 60 }, freshSeed) : [])]
  console.info(`[chaos] ${name}: seeds=${seeds.join(',')}`)
  return seeds
}

/**
 * Runs `run` once per seed (sequentially: faults are process-level) and turns a
 * failure into one that names the seed and how to replay it.
 */
export async function forEachChaosSeed(name: string, options: ChaosSeedOptions, run: (random: SeededRandom) => Promise<void>) {
  for (const seed of chaosSeeds(name, options)) {
    try {
      await run(seededRandom(seed))
    } catch (error) {
      const message = error instanceof Error ? error.stack ?? error.message : String(error)
      throw new Error(`[chaos] ${name} failed at seed ${seed} (replay: POUTINE_CHAOS_SEED=${seed}).\n${message}`, { cause: error })
    }
  }
}
