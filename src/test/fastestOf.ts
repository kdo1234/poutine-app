/**
 * The fastest of `runs` timings of `work`, in milliseconds.
 *
 * A linear-time guard compares a run against a bound a quadratic implementation misses by an order
 * of magnitude. One slow run on a loaded machine is a scheduling hiccup, not a regression, so the
 * guard takes the fastest of a few runs: a real quadratic is slow on every run.
 */
export function fastestOf(runs: number, work: () => void): number {
  let best = Infinity
  for (let i = 0; i < runs; i++) {
    const started = performance.now()
    work()
    best = Math.min(best, performance.now() - started)
  }
  return best
}
