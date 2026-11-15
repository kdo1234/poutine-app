import { it } from 'vitest'

// Spins without yielding until the watchdog kills the process. The hour bound is past
// every stall limit this fixture is run under; a test timeout cannot finish it first.
const spinUntil = Date.now() + 60 * 60 * 1000
it('never finishes', () => {
  let sink = 0
  while (Date.now() < spinUntil) sink += Math.sqrt(2)
  return sink
})
