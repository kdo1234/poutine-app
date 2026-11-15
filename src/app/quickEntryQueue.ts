import { useCallback, useMemo, useRef, useState } from 'react'
import { logRuntimeError } from '../services/logger'
import type { QuickEntryRequest } from '../components/QuickEntryDialog'

/**
 * The window's Quick Entry requests, worked through one at a time (the head is the open
 * dialog). A request that arrives while one is open waits behind it: the user's draft is
 * never replaced, and two shares never overwrite each other. A Mac share (`shareId`) is
 * acknowledged to main, which deletes its file, only once its save succeeded or the user
 * discarded it (electron/macShareQueue.ts, STORE-4).
 */

export type QuickEntryRequestInput = Omit<QuickEntryRequest, 'id'>
export type QuickEntryOutcome = 'saved' | 'discarded'

function hasInput(request: QuickEntryRequestInput) {
  return Boolean(request.text?.trim() || request.imageDataUrl || request.files?.length)
}

function sameContent(a: QuickEntryRequestInput, b: QuickEntryRequestInput) {
  return (a.text ?? '') === (b.text ?? '') && (a.imageDataUrl ?? '') === (b.imageDataUrl ?? '') && (a.source ?? '') === (b.source ?? '')
    && (a.projectId ?? '') === (b.projectId ?? '') && (a.suggestedKind ?? '') === (b.suggestedKind ?? '')
    && (a.url ?? '') === (b.url ?? '')
}

/**
 * `queue` with `request` added, or `queue` itself when the request adds nothing: a share
 * already waiting (main sends it again after a reload), an empty request while the dialog
 * is open (it is already there), or the same content again (a second Quick Entry press).
 */
export function enqueueQuickEntryRequest(queue: readonly QuickEntryRequest[], request: QuickEntryRequestInput, id: string): readonly QuickEntryRequest[] {
  if (request.shareId && queue.some((entry) => entry.shareId === request.shareId)) return queue
  if (!request.shareId && queue.length > 0) {
    if (!hasInput(request)) return queue
    if (queue.some((entry) => !entry.shareId && sameContent(entry, request))) return queue
  }
  return [...queue, { ...request, id }]
}

/** `queue` without the request `id` (saved or discarded). */
export function finishQuickEntryRequest(queue: readonly QuickEntryRequest[], id: string): readonly QuickEntryRequest[] {
  return queue.some((entry) => entry.id === id) ? queue.filter((entry) => entry.id !== id) : queue
}

export type QuickEntryShareAcknowledger = (shareId: string) => unknown

export function useQuickEntryQueue(acknowledgeShare: QuickEntryShareAcknowledger = defaultShareAcknowledger) {
  const [queue, setQueue] = useState<readonly QuickEntryRequest[]>([])
  const nextId = useRef(1)
  const enqueue = useCallback((request: QuickEntryRequestInput) => {
    const id = `quick-entry-${nextId.current++}`
    setQueue((current) => enqueueQuickEntryRequest(current, request, id))
  }, [])
  const finish = useCallback((request: QuickEntryRequest, _outcome: QuickEntryOutcome) => {
    if (request.id) { const id = request.id; setQueue((current) => finishQuickEntryRequest(current, id)) }
    // Saved, or discarded by the user: either way main may delete the share's file now.
    // best-effort: an ack main never sees leaves the share in its queue for next launch.
    if (request.shareId) void Promise.resolve(acknowledgeShare(request.shareId)).catch((error) => logRuntimeError('share.acknowledge_failed', error))
  }, [acknowledgeShare])
  return useMemo(() => ({
    current: queue[0] ?? null,
    /** Requests waiting behind the open one. */
    waiting: Math.max(0, queue.length - 1),
    enqueue,
    finish,
  }), [enqueue, finish, queue])
}

function defaultShareAcknowledger(shareId: string) {
  return window.poutine?.acknowledgeShare?.(shareId)
}
