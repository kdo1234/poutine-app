import { describe, expect, it, vi } from 'vitest'
import { flushedEvent, flushListenerReadyEvent, flushRequestEvent, installUnsavedFlushBridge, quitCancelledEvent, quitFlushReason } from './unsavedFlushBridge'

type Request = { requestId: string; reason: string }

function bridge() {
  const target = new EventTarget()
  const complete = vi.fn()
  const timers: Array<{ run: () => void; cancelled: boolean }> = []
  const { request, quitStarted, quitCancelled, askQuitStarted } = installUnsavedFlushBridge({
    target,
    complete,
    timeoutMs: 10_000,
    setTimer: (run) => {
      const timer = { run, cancelled: false }
      timers.push(timer)
      return () => { timer.cancelled = true }
    },
  })
  const expire = () => { for (const timer of timers) if (!timer.cancelled) timer.run() }
  const seen: Request[] = []
  /** The page's listener: takes each request (cancels it) and answers `ok`. */
  const listen = (ok: boolean) => target.addEventListener(flushRequestEvent, (event) => {
    event.preventDefault()
    const detail = (event as CustomEvent<Request>).detail
    seen.push(detail)
    target.dispatchEvent(new CustomEvent(flushedEvent, { detail: { requestId: detail.requestId, ok } }))
  })
  /** A page that takes each request and never answers (a write slower than the deadline). */
  const take = () => target.addEventListener(flushRequestEvent, (event) => event.preventDefault())
  /** The page's late answer. */
  const answer = (requestId: string, ok: boolean) => target.dispatchEvent(new CustomEvent(flushedEvent, { detail: { requestId, ok } }))
  const ready = () => target.dispatchEvent(new Event(flushListenerReadyEvent))
  return { target, request, quitStarted, quitCancelled, askQuitStarted, complete, expire, listen, take, answer, ready, seen }
}

describe('installUnsavedFlushBridge (preload: main asks the page to save)', () => {
  it('answers main with the page\'s result, and sends nothing again when the page says it is ready', () => {
    const b = bridge()
    b.listen(true)
    b.request('req_1', quitFlushReason)
    expect(b.complete).toHaveBeenCalledWith('req_1', true)
    b.ready()
    expect(b.seen).toEqual([{ requestId: 'req_1', reason: quitFlushReason }])
    expect(b.complete).toHaveBeenCalledTimes(1)
  })

  it('answers false at the timeout when no page took the request', () => {
    const b = bridge()
    b.request('req_1', 'window-close')
    expect(b.complete).not.toHaveBeenCalled()
    b.expire()
    expect(b.complete).toHaveBeenCalledWith('req_1', false)
  })

  it('says nothing at the timeout when the page took the request and is still saving: main\'s own deadline reports it as timed out, not as a refusal', () => {
    const b = bridge()
    b.take()
    b.request('req_1', quitFlushReason)
    b.expire()
    expect(b.complete).not.toHaveBeenCalled()
    b.answer('req_1', true)
    expect(b.complete).toHaveBeenCalledWith('req_1', true)
  })

  it('sends a quit request the loading page missed once its listener is ready, and only once (QUIT-INPUT)', () => {
    const b = bridge()
    b.request('req_quit', quitFlushReason)
    b.listen(true)
    b.ready()
    expect(b.seen).toEqual([{ requestId: 'req_quit', reason: quitFlushReason }])
    // Main is still waiting, so it gets the page's answer, not the timeout.
    expect(b.complete).toHaveBeenCalledWith('req_quit', true)
    b.expire()
    b.ready()
    expect(b.seen).toHaveLength(1)
    expect(b.complete).toHaveBeenCalledTimes(1)
  })

  it('still sends the missed quit request after main stopped waiting, and keeps no other missed request', () => {
    const b = bridge()
    b.request('req_close', 'window-close')
    b.request('req_quit', quitFlushReason)
    b.expire()
    expect(b.complete.mock.calls).toEqual([['req_close', false], ['req_quit', false]])
    b.listen(true)
    b.ready()
    expect(b.seen).toEqual([{ requestId: 'req_quit', reason: quitFlushReason }])
    expect(b.complete).toHaveBeenCalledTimes(2)
  })

  it('a cancelled quit tells the page, and drops a quit request it never took', () => {
    const b = bridge()
    const cancelled = vi.fn()
    b.quitStarted()
    b.target.addEventListener(quitCancelledEvent, cancelled)
    b.quitCancelled()
    expect(cancelled).toHaveBeenCalledTimes(1)
    b.ready()
    expect(b.seen).toEqual([])
  })

  it('locks a document that began during the quit: told at startup, sent when the page is ready (a reload)', () => {
    const b = bridge()
    b.quitStarted()
    b.listen(true)
    expect(b.seen).toEqual([])
    b.ready()
    expect(b.seen).toEqual([{ requestId: 'quit-started', reason: quitFlushReason }])
    // Main asked nothing of this document, so it is answered nothing.
    expect(b.complete).not.toHaveBeenCalled()
  })

  it('asks main at startup: a yes locks the document, a no or a failed ask does not', async () => {
    const yes = bridge()
    yes.listen(true)
    yes.ready()
    await yes.askQuitStarted(async () => true)
    expect(yes.seen).toEqual([{ requestId: 'quit-started', reason: quitFlushReason }])
    const no = bridge()
    no.ready()
    await no.askQuitStarted(async () => false)
    await no.askQuitStarted(async () => { throw new Error('ipc down') })
    expect(no.seen).toEqual([])
  })

  it('sends at once when main\'s answer comes after the page is ready', () => {
    const b = bridge()
    b.listen(true)
    b.ready()
    b.quitStarted()
    expect(b.seen).toEqual([{ requestId: 'quit-started', reason: quitFlushReason }])
  })

  it('keeps main\'s own missed quit request over the startup answer, so main gets the page\'s result', () => {
    const b = bridge()
    b.request('req_quit', quitFlushReason)
    b.quitStarted()
    b.listen(true)
    b.ready()
    expect(b.seen).toEqual([{ requestId: 'req_quit', reason: quitFlushReason }])
    expect(b.complete).toHaveBeenCalledWith('req_quit', true)
  })
})
