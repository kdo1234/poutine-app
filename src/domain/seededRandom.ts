import { fnv1a32 } from './fnv1a.ts'

/**
 * The one seeded pseudo-random generator (mulberry32): the same seed always gives the same
 * sequence. Eval sampling, chaos and property tests, the agent walk, the sync soak, scrambled
 * order cards and seeded visual noise all draw from here, so a run can be replayed from its
 * recorded seed. Not for ids or secrets: those come from the crypto helpers in `ids.ts`.
 */
export type SeededRandom = {
  readonly seed: number
  /** A float in [0, 1). */
  next: () => number
  /** An integer in [min, max] (inclusive). */
  int: (min: number, max: number) => number
  chance: (probability: number) => boolean
  pick: <T>(values: readonly T[]) => T
}

export function seededRandom(seed: number): SeededRandom {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
  return {
    seed,
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    chance: (probability) => next() < probability,
    pick: (values) => {
      const wanted = Math.floor(next() * values.length)
      for (const [index, value] of values.entries()) {
        if (index === wanted) return value
      }
      throw new Error('pick needs at least one value')
    }
  }
}

/**
 * An independent stream of `seed` named by `label`: draws for one label never shift another's,
 * so concurrent or resumed work (one stream per atom, per test case) replays the same from one seed.
 */
export function seededStream(seed: number, label: string): SeededRandom {
  return seededRandom(fnv1a32(`${seed >>> 0}:${label}`))
}

/** A fresh unsigned 32-bit seed from the crypto source, for a run that will record it. */
export function freshSeed(): number {
  const word = new Uint32Array(1)
  globalThis.crypto.getRandomValues(word)
  return word[0] ?? 0
}
