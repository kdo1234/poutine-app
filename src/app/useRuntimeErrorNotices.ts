import { useEffect, useRef } from 'react'
import { runtimeErrorNoticeMessage, runtimeErrorNoticeTitle, type AppNoticeInput } from '../domain/appNotices'
import { subscribeRuntimeErrorNotices, type RuntimeErrorNotice } from '../services/runtimeDiagnostics'
import { publishAppNotice, resolveAppNotice } from './appNoticeStore'
import { nowMs } from '../domain/dateKeys'

/** The same runtime error is shown at most once per this window. */
const runtimeErrorNoticeThrottleMs = 30_000
/** The runtime errors kept in the error tray (the newest). */
export const runtimeErrorNoticeLimit = 8

/** What makes two notices the same error for throttling. */
export function runtimeErrorNoticeKey(notice: RuntimeErrorNotice): string {
  return `runtime:${notice.event}:${notice.message}:${notice.source ?? ''}:${notice.line ?? ''}:${notice.column ?? ''}`
}

/**
 * The tray notice for an escaped runtime error (SE1, D-SE2): generic copy and its ref. The raw
 * message is only in Copy details; the stack, the source file:line and the diagnostics path stay
 * in the diagnostics log, never in the UI.
 */
export function runtimeErrorAppNotice(notice: RuntimeErrorNotice): AppNoticeInput {
  return {
    key: runtimeErrorNoticeKey(notice),
    noticeClass: 'operation',
    title: runtimeErrorNoticeTitle,
    message: runtimeErrorNoticeMessage,
    details: `${notice.event}: ${notice.message}`,
    ref: notice.ref,
    // An error that happened, not a standing problem: closing it resolves it (it shows again only if it happens again).
    oneOff: true,
  }
}

/** Surfaces uncaught runtime errors in the error tray, each distinct error at most once per `runtimeErrorNoticeThrottleMs`. */
export function useRuntimeErrorNotices() {
  const lastShownAt = useRef(new Map<string, number>())
  const shown = useRef<string[]>([])
  useEffect(() => {
    return subscribeRuntimeErrorNotices((notice) => {
      const key = runtimeErrorNoticeKey(notice)
      const now = nowMs()
      if (now - (lastShownAt.current.get(key) ?? 0) < runtimeErrorNoticeThrottleMs) return
      lastShownAt.current.set(key, now)
      publishAppNotice(runtimeErrorAppNotice(notice))
      shown.current = [...shown.current.filter((existing) => existing !== key), key]
      while (shown.current.length > runtimeErrorNoticeLimit) {
        const oldest = shown.current.shift()
        if (oldest) resolveAppNotice(oldest)
      }
    })
  }, [])
}
