/**
 * The Listening screen's link to a player: the iOS native plugin or the Mac renderer player, both
 * behind `ListeningPlayerNative`. It mirrors the player's state, remembers the loaded walk for resume,
 * and hands the player's event log to `applyListeningEvents`: when the screen opens, when the app comes
 * back to the foreground, and whenever the player reports pending events while the app is visible
 * (on iOS the WebView is suspended while the phone is locked, so those drains happen on return).
 *
 * Synced resume: the drains that matter for it also flush the newest position to the concept's study
 * (`flushListened`): on pause, on stop and at the end of a walk, when the app goes to the background
 * or comes back from it (iOS hands over the events it logged while locked), and before the page goes
 * away (Mac quit or reload). Between those, the reducer writes at most once a minute.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ListeningEventApplier } from './applyListeningEvents'
import { idleListeningPlayerState, ListeningAudioSessionBusyError, type ListeningPlayerNative, type ListeningPlayerState } from './listeningPlayerNative'
import { resumePositionFor, type ListeningStateStore } from './listeningState'
import { learnAudioPath, type ListeningCommand, type ListeningPosition, type ListeningProgram } from './types'
import { reportUiPromiseFailure } from '../../app/appNoticeStore'

export interface ListeningSession {
  state: ListeningPlayerState
  /** The walk the player has (when it is the one this device loaded), for sentence progress. */
  program: ListeningProgram | null
  /** Why the last play did not start: Poutine is recording (iOS, `ListeningAudioSessionBusyError`). */
  blocked: string | null
  /** A walk to resume, when the player is idle and this device has one (`at`: when the position was recorded). */
  resumable: { program: ListeningProgram; position: ListeningPosition; at: string | null } | null
  /** Loads a walk; `startPosition` (a resume from the synced position) starts it there. */
  start(program: ListeningProgram, startPosition?: ListeningPosition): Promise<void>
  resume(): Promise<void>
  command(name: ListeningCommand): Promise<void>
  setSpeed(rate: number): Promise<void>
  /** Ends the walk (the event log is applied first). */
  stop(): Promise<void>
  /** Applies the player's event log; `flush` also writes the newest position to the study. */
  drain(options?: { flush?: boolean }): Promise<void>
}

function isVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

export function useListeningSession({ player, store, applier }: { player: ListeningPlayerNative; store: ListeningStateStore; applier: ListeningEventApplier }): ListeningSession {
  const [state, setState] = useState<ListeningPlayerState>(idleListeningPlayerState)
  const [blocked, setBlocked] = useState<string | null>(null)
  const [saved, setSaved] = useState(() => store.load())
  const draining = useRef<Promise<void> | null>(null)
  // A flush asked for while a drain is already running is done by a follow-up drain.
  const flushWanted = useRef(false)

  const drain = useCallback(function drain(options: { flush?: boolean } = {}): Promise<void> {
    if (options.flush) flushWanted.current = true
    if (draining.current) {
      if (!options.flush) return draining.current
      return (async () => {
        await draining.current
        return (flushWanted.current ? drain({ flush: true }) : undefined)
      })()
    }
    const run = (async () => {
      const events = await player.drainEvents()
      const flush = flushWanted.current
      flushWanted.current = false
      if (events.length > 0 || store.load().pendingEvents.length > 0 || flush) await applier.apply(events, { flushListened: flush })
      setSaved(store.load())
    })().finally(() => {
      draining.current = null
    })
    draining.current = run
    return run
  }, [player, store, applier])

  // Mirror the player, and apply what it logged while the screen was away.
  useEffect(() => {
    let cancelled = false
    let unsubscribe: (() => void) | null = null
    void (async () => {
      try {
        const stop = await player.onStateChange((next) => setState(next))
        if (cancelled) stop()
        else unsubscribe = stop
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    void (async () => {
      try {
        const next = await player.state()
        if (!cancelled) setState(next)
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    void drain()
    const onVisibility = () => {
      // Going to the background or coming back: either way the newest position goes to the study.
      if (!isVisible()) {
        void drain({ flush: true })
        return
      }
      void (async () => {
        try {
          const next = await player.state()
          if (!cancelled) setState(next)
        } catch (error: unknown) {
          return reportUiPromiseFailure(error)
        }
      })()
      void drain({ flush: true })
    }
    const onPageHide = () => void drain({ flush: true })
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      cancelled = true
      unsubscribe?.()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [player, drain])

  // Paused (on screen, headphones, Watch): write where listening got to.
  const previousStatus = useRef(state.status)
  useEffect(() => {
    const previous = previousStatus.current
    previousStatus.current = state.status
    if (state.status === 'paused' && previous === 'playing') void drain({ flush: true })
  }, [state.status, drain])

  useEffect(() => {
    if (state.pendingEventCount > 0 && isVisible()) void drain()
  }, [state.pendingEventCount, drain])

  // A finished walk is not offered for resume. A walk loaded while this drain waited stays.
  useEffect(() => {
    if (state.status !== 'finished' || !saved.program || saved.program.id !== state.programId) return
    let cancelled = false
    void (async () => {
      try {
        await drain({ flush: true })
        if (cancelled) return
        store.save({ ...store.load(), program: null, position: null, positionAt: null })
        setSaved(store.load())
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    return () => { cancelled = true }
  }, [state.status, state.programId, saved.program, store, drain])

  // A play the player refused because Poutine is recording: say why and mirror where it stays.
  const played = useCallback(async (playing: Promise<ListeningPlayerState>) => {
    try {
      setState(await playing)
      setBlocked(null)
    } catch (error) {
      if (!(error instanceof ListeningAudioSessionBusyError)) throw error
      setBlocked(error.message)
      setState(await player.state())
    }
  }, [player])

  const remember = useCallback((program: ListeningProgram, keepPosition: boolean) => {
    const current = store.load()
    store.save(keepPosition ? { ...current, program } : { ...current, program, position: null, positionAt: null })
    setSaved(store.load())
  }, [store])

  const start = useCallback(async (program: ListeningProgram, startPosition?: ListeningPosition) => {
    await drain({ flush: true })
    remember(program, false)
    const resume = startPosition && startPosition.programId === program.id ? { resume: startPosition } : {}
    await played(player.load(program, learnAudioPath, { autoplay: true, ...resume }))
  }, [player, drain, remember, played])

  const resume = useCallback(async () => {
    await drain()
    const current = store.load()
    if (!current.program) return
    const position = resumePositionFor(current, current.program.id)
    remember(current.program, true)
    await played(player.load(current.program, learnAudioPath, { autoplay: true, ...(position ? { resume: position } : {}) }))
  }, [player, store, drain, remember, played])

  const command = useCallback(async (name: ListeningCommand) => {
    await played(player.command(name))
  }, [player, played])

  const setSpeed = useCallback(async (rate: number) => {
    setState(await player.setSpeed(rate))
  }, [player])

  const stop = useCallback(async () => {
    setState(await player.unload())
    await drain({ flush: true })
  }, [player, drain])

  const program = saved.program && state.programId === saved.program.id ? saved.program : null
  const position = saved.program ? resumePositionFor(saved, saved.program.id) : null
  const resumable = state.status === 'idle' && saved.program && position ? { program: saved.program, position, at: saved.positionAt } : null
  return { state, program, blocked, resumable, start, resume, command, setSpeed, stop, drain }
}
