import fc from 'fast-check'
import { vi } from 'vitest'
import { freshSeed } from '../domain/seededRandom'
import { errorMessage } from '../domain/errors.ts'

/**
 * Shared settings for the model-based / property-based tests (`*.prop.test.ts`).
 *
 * - `npm test` runs every property with its small, CI-friendly run count.
 * - `npm run test:props:deep` sets POUTINE_PROPS_DEEP=1: many more runs and longer
 *   operation sequences (nightly).
 * - Every property prints its seed. To replay a failure, run the same file with
 *   POUTINE_PROP_SEED=<seed> (and POUTINE_PROP_PATH=<path> to jump straight to the
 *   shrunk counterexample); both are printed in the failure message.
 * - POUTINE_PROP_RUNS=<n> overrides the run count of every property.
 */
const propsDeep = process.env.POUTINE_PROPS_DEEP === '1'

function envInteger(name: string): number | undefined {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isInteger(value) ? value : undefined
}

/** Vitest timeout for a property test: generous in the fast suite, an hour when deep. */
export function propertyTestTimeout(fastMs = 120_000) {
  return propsDeep ? 3_600_000 : fastMs
}

/** Longest generated operation sequence: short in the fast suite, long in the deep one. */
function maxOperations(fast: number, deep = fast * 3) {
  return propsDeep ? deep : fast
}

/** A random operation sequence for a model-based run: 1..maxOperations(fast) steps,
 *  spread over the whole range (fast-check's default size keeps arrays short). */
export function operationSequence<T>(operation: fc.Arbitrary<T>, fast: number, deep?: number) {
  return fc.array(operation, { minLength: 1, maxLength: maxOperations(fast, deep), size: 'max' })
}

export type PropertyRunOptions = {
  /** Runs in `npm test`. */
  runs: number
  /** Runs under `npm run test:props:deep` (default 40x `runs`). */
  deepRuns?: number
  /** Inputs always run first (e.g. minimized counterexamples of fixed bugs). */
  examples?: unknown[][]
}

function propertyRunCount(options: PropertyRunOptions) {
  const override = envInteger('POUTINE_PROP_RUNS')
  if (override !== undefined && override > 0) return override
  return propsDeep ? options.deepRuns ?? options.runs * 40 : options.runs
}

/**
 * fc.assert with the repo's run counts, a printed seed, and a failure message that
 * says how to replay the shrunk counterexample.
 */
export async function assertProperty<Ts extends [unknown, ...unknown[]]>(
  name: string,
  property: fc.IAsyncPropertyWithHooks<Ts> | fc.IPropertyWithHooks<Ts>,
  options: PropertyRunOptions & { examples?: Ts[] },
) {
  const seed = envInteger('POUTINE_PROP_SEED') ?? (freshSeed() | 0)
  const path = process.env.POUTINE_PROP_PATH || undefined
  const numRuns = propertyRunCount(options)
  console.info(`[prop] ${name}: seed=${seed} runs=${numRuns}${path ? ` path=${path}` : ''}`)
  try {
    await fc.assert(property, { seed, path, numRuns: path ? 1 : numRuns, examples: options.examples ?? [] })
  } catch (error) {
    const message = errorMessage(error)
    throw new Error(`[prop] ${name} failed (replay: POUTINE_PROP_SEED=${seed} plus the path below).\n${message}`, { cause: error })
  }
}

/**
 * Clears every vi.fn on `api` (calls, results, implementations). A model-based run
 * installs a mocked platform API per generated case; the recorded calls hold file
 * texts and index bytes, and hundreds of cases otherwise exhaust the heap.
 */
export function releaseMocks(api: object) {
  for (const value of Object.values(api)) {
    if (vi.isMockFunction(value)) value.mockReset()
  }
}
