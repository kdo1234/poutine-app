import { useCallback, useInsertionEffect, useEffect, useRef, useState, type DependencyList } from 'react'
import { errorMessageOr, isAbortError, linkSignals } from '../domain/errors'

/** A load's state (SE7): loading, ready with its value, or unavailable with why. */
export type LatestAsyncState<T> =
  | { phase: 'loading' }
  | { phase: 'ready'; value: T }
  | { phase: 'unavailable'; reason: string }

export type LatestAsyncOptions = {
  /** Wait after a dependency change before starting. Retry starts at once. */
  debounceMs?: number
  /** Keep the last ready value visible until the next answer arrives. */
  keepPrevious?: boolean
}

export type LatestAsync<T> = {
  state: LatestAsyncState<T>
  /** Loads again (the Retry button). An optional signal aborts that load. */
  retry: (signal?: AbortSignal) => void
  /** A newer value from elsewhere (a status event): it wins over a load still running. */
  set: (value: T) => void
}

/**
 * The UI promise owner for a load a panel shows (SE1/SE7): only the latest call's answer is
 * applied, a rejection becomes `unavailable` with its reason (never an escaped rejection), an
 * abort is cancellation rather than a failure, and Retry runs it again. `load` null means there
 * is nothing to load (the platform lacks it, or the panel is not showing it); an answer still in
 * flight is dropped. The signal aborts when a newer load starts.
 */
export function useLatestAsync<T>(
  load: ((signal: AbortSignal) => Promise<T>) | null | undefined,
  deps: DependencyList,
  options?: LatestAsyncOptions,
): LatestAsync<T> {
  const [state, setState] = useState<LatestAsyncState<T>>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const generation = useRef(0)
  const loadRef = useRef(load)
  const optionsRef = useRef(options)
  const retryNow = useRef(false)
  const retrySignal = useRef<AbortSignal | undefined>(undefined)
  useInsertionEffect(() => { optionsRef.current = options })
  // Declared before the load effect, so the load runs the latest function.
  useEffect(() => { loadRef.current = load })
  useEffect(() => {
    const run = loadRef.current
    const mine = ++generation.current
    const controller = new AbortController()
    const extra = retrySignal.current
    const immediate = retryNow.current
    retrySignal.current = undefined
    retryNow.current = false
    if (!run) return () => { controller.abort() }
    const start = () => {
      if (generation.current !== mine) return
      const signal = extra ? linkSignals(controller.signal, extra) : controller.signal
      setState((current) => (optionsRef.current?.keepPrevious && current.phase === 'ready' ? current : { phase: 'loading' }))
      void (async () => {
        const pending = run(signal)
        let value: Awaited<typeof pending>
        try {
          value = await pending
        } catch (error: unknown) {
          if (generation.current !== mine || signal.aborted || isAbortError(error)) return
          setState({ phase: 'unavailable', reason: errorMessageOr(error, 'It could not be loaded.') })
          return
        }
        if (generation.current === mine && !signal.aborted) setState({ phase: 'ready', value })
      })()
    }
    const debounce = immediate ? 0 : optionsRef.current?.debounceMs ?? 0
    // A zero wait starts now. setTimeout(0) is the sequencing ban, not a debounce.
    const timer = debounce > 0 ? setTimeout(start, debounce) : undefined
    if (!timer) start()
    return () => {
      if (timer) clearTimeout(timer)
      generation.current += 1
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's deps decide when to reload
  }, [...deps, attempt])
  const retry = useCallback((signal?: AbortSignal) => {
    // A Retry button passes its click event. Only a real signal aborts the load.
    retrySignal.current = signal instanceof AbortSignal ? signal : undefined
    retryNow.current = true
    setAttempt((value) => value + 1)
  }, [])
  const set = useCallback((value: T) => {
    generation.current += 1
    setState({ phase: 'ready', value })
  }, [])
  return { state, retry, set }
}
