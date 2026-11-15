import { useInsertionEffect, useEffect, useRef } from 'react'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { addCounts, EMPTY_DAY, type DayCounts } from './activityLog'
import { subscribeLearnActivity } from './activityEvents'
import { learnDeviceTag } from './learndayIds'
import { learnDayKey } from '../../domain/learnDayStart'

const FLUSH_DELAY_MS = 800

/**
 * The only writer of `learnday` objects. Collects activity events and, shortly after the last
 * one, adds them to this device's counts for the day (`learndayAddCounts`: an increment over the
 * file as it is when the write runs, so windows and scenes sharing the device tag never write
 * their own totals over each other's). Saves are serialized; a save that did not land keeps its
 * delta for the next flush, so no activity is dropped and no unknown base is written as zero.
 * Mounted once, inside the app shell.
 */
export function LearnActivityRecorder() {
  const { learndayAddCounts } = useRecordActions()
  const addRef = useRef(learndayAddCounts)
  useInsertionEffect(() => { addRef.current = learndayAddCounts })

  useEffect(() => {
    const device = learnDeviceTag()
    /** Deltas not saved yet, per local day. */
    const pending = new Map<string, DayCounts>()
    let timer: ReturnType<typeof setTimeout> | null = null
    let saving: Promise<unknown> = Promise.resolve()

    const keep = (date: string, delta: DayCounts) => {
      pending.set(date, addCounts(pending.get(date) ?? EMPTY_DAY, delta))
    }

    const flush = () => {
      if (timer) clearTimeout(timer)
      timer = null
      if (pending.size === 0) return
      const days = [...pending]
      pending.clear()
      saving = (async () => {
        await saving
        for (const [date, delta] of days) {
          // best-effort: a failed save stays in the pending days and the next flush retries it
          const saved = await addRef.current(date, device, delta).catch(() => null)
          if (!saved) keep(date, delta)
        }
      })()
    }

    const unsubscribe = subscribeLearnActivity((delta) => {
      keep(learnDayKey(), addCounts(EMPTY_DAY, delta))
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, FLUSH_DELAY_MS)
    })
    const onHide = () => { if (document.visibilityState === 'hidden') flush() }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', flush)
    return () => {
      flush()
      unsubscribe()
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', flush)
    }
  }, [])

  return null
}
