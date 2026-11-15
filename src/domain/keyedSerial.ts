/**
 * The one serial queue (N4, R4c): each step starts after the step before it settled. A
 * rejected step does not poison the next one: that caller gets the rejection, and the
 * following step still runs. `serialChain` is one queue; `serialByKey` keeps one per key and
 * drops a key's entry when its chain settles, so an idle key holds nothing.
 */

type Step<T> = () => Promise<T> | T

/** `step` once `previous` settled, and a tail that settles after it and never rejects. */
function chained<T>(previous: Promise<void>, step: Step<T>, onFailure?: (error: unknown) => void) {
  const result = (async () => {
    await previous
    return step()
  })()
  const tail = (async () => {
    try {
      await result
    } catch (error) {
      onFailure?.(error)
    }
  })()
  return { result, tail }
}

export interface SerialChainOptions {
  /** Told of each step that rejected (its caller's promise rejects too), before the next step starts. */
  onFailure?: (error: unknown) => void
}

/** One queue: `run` starts `step` after every step queued before it settled. */
export function serialChain(options: SerialChainOptions = {}) {
  let tail: Promise<void> = Promise.resolve()

  function run<T>(step: Step<T>): Promise<T> {
    const next = chained(tail, step, options.onFailure)
    tail = next.tail
    return next.result
  }

  /** Settles once every step queued so far has; never rejects. */
  function settled(): Promise<void> {
    return tail
  }

  return { run, settled }
}

/** One ordered chain per key. */
export function serialByKey<K = string>() {
  const chains = new Map<K, Promise<void>>()

  function run<T>(key: K, step: Step<T>): Promise<T> {
    const { result, tail } = chained(chains.get(key) ?? Promise.resolve(), step)
    chains.set(key, tail)
    void (async () => {
      await tail
      if (chains.get(key) === tail) chains.delete(key)
    })()
    return result
  }

  /** The chain still running for `key`, or a resolved promise when nothing is. */
  function settled(key: K): Promise<void> {
    return chains.get(key) ?? Promise.resolve()
  }

  /** Every chain that was running when this was called. */
  async function drain(): Promise<void> {
    await Promise.all([...chains.values()])
  }

  return { run, settled, drain, size: () => chains.size }
}
