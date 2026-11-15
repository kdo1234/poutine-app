import { describe, expect, it, vi } from 'vitest'
import { createAppShutdown, rendererFlushRefused, windowMayCloseAfterFlush, type ShutdownStep } from './appShutdown'

function harness(steps: ShutdownStep[]) {
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = []
  const events: string[] = []
  const finish = vi.fn((outcome: string) => { events.push(`finish:${outcome}`) })
  const forceExit = vi.fn(() => { events.push('force-exit') })
  const cancelled = vi.fn(() => { events.push('cancelled') })
  const log = {
    info: vi.fn((event: string) => { events.push(event) }),
    warn: vi.fn((event: string) => { events.push(event) }),
  }
  const shutdown = createAppShutdown({
    steps,
    deadlineMs: 12_000,
    progressMs: 2_000,
    quitGraceMs: 3_000,
    finish,
    cancelled,
    forceExit,
    log,
    now: () => 0,
    setTimer: (run, ms) => {
      const timer = { run, ms, cancelled: false }
      timers.push(timer)
      return { cancel: () => { timer.cancelled = true } }
    },
  })
  const fire = (ms: number) => {
    for (const timer of timers.filter((entry) => entry.ms === ms && !entry.cancelled)) {
      timer.cancelled = true
      timer.run()
    }
  }
  return { shutdown, finish, cancelled, forceExit, log, events, fire }
}

function step(name: string, events: string[], run: () => Promise<unknown> = async () => {}): ShutdownStep {
  return { name, run: async () => { events.push(`run:${name}`); return run() } }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('app shutdown', () => {
  it('holds the quit, runs every flush step in order, then finishes once', async () => {
    const order: string[] = []
    const app = harness([step('renderer-flush', order), step('workspace-git-flush', order), step('index-service', order)])
    expect(app.shutdown.request()).toBe('hold')
    await settle()
    expect(order).toEqual(['run:renderer-flush', 'run:workspace-git-flush', 'run:index-service'])
    expect(app.finish).toHaveBeenCalledTimes(1)
    expect(app.finish).toHaveBeenCalledWith('flushed')
    expect(app.events.filter((event) => event === 'app.shutdown_step')).toHaveLength(3)
    // finish called app.quit(): its before-quit goes ahead.
    expect(app.shutdown.request()).toBe('proceed')
    expect(app.finish).toHaveBeenCalledTimes(1)
  })

  it('holds a second quit that comes while a step is still saving', async () => {
    let release = () => {}
    const app = harness([{ name: 'renderer-flush', run: () => new Promise<void>((resolve) => { release = resolve }) }])
    expect(app.shutdown.request()).toBe('hold')
    expect(app.shutdown.request()).toBe('hold')
    expect(app.finish).not.toHaveBeenCalled()
    release()
    await settle()
    expect(app.finish).toHaveBeenCalledTimes(1)
  })

  it('keeps going after a failed step', async () => {
    const order: string[] = []
    const app = harness([step('renderer-flush', order, () => Promise.reject(new Error('renderer gone'))), step('index-service', order)])
    app.shutdown.request()
    await settle()
    expect(order).toEqual(['run:renderer-flush', 'run:index-service'])
    expect(app.log.warn).toHaveBeenCalledWith('app.shutdown_step_failed', { step: 'renderer-flush', message: 'renderer gone' })
    expect(app.finish).toHaveBeenCalledWith('flushed')
  })

  it('finishes at the deadline when a step never ends, and skips the steps after it', async () => {
    const order: string[] = []
    const app = harness([step('renderer-flush', order, () => new Promise(() => {})), step('index-service', order)])
    app.shutdown.request()
    await settle()
    expect(app.finish).not.toHaveBeenCalled()
    app.fire(12_000)
    await settle()
    expect(app.finish).toHaveBeenCalledWith('deadline')
    expect(app.log.warn).toHaveBeenCalledWith('app.shutdown_deadline', { deadlineMs: 12_000, pendingStep: 'renderer-flush' })
    expect(order).toEqual(['run:renderer-flush'])
  })

  it('never cuts the queued vault writes: a write slowed past the deadline is waited for and logged, then the quit goes on', async () => {
    const order: string[] = []
    let release = () => {}
    const app = harness([
      step('renderer-flush', order),
      { ...step('vault-writes', order, () => new Promise<void>((resolve) => { release = resolve })), unbounded: true },
      step('workspace-git-flush', order),
    ])
    app.shutdown.request()
    await settle()
    app.fire(12_000)
    await settle()
    expect(app.finish).not.toHaveBeenCalled()
    app.fire(2_000)
    app.fire(2_000)
    expect(app.events.filter((event) => event === 'app.shutdown_waiting')).toHaveLength(2)
    expect(app.shutdown.request()).toBe('hold')
    release()
    await settle()
    expect(app.finish).toHaveBeenCalledWith('deadline')
    // Past the deadline the bounded git flush is skipped; the files are on disk.
    expect(order).toEqual(['run:renderer-flush', 'run:vault-writes'])
  })

  it('still runs the vault writes when the deadline comes during a step before them', async () => {
    const order: string[] = []
    const app = harness([
      step('renderer-flush', order, () => new Promise(() => {})),
      { ...step('vault-writes', order), unbounded: true },
      step('index-service', order),
    ])
    app.shutdown.request()
    await settle()
    app.fire(12_000)
    await settle()
    expect(order).toEqual(['run:renderer-flush', 'run:vault-writes'])
    expect(app.finish).toHaveBeenCalledWith('deadline')
  })

  it('a confirm step that answers keep-open cancels the shutdown: no later step, no finish, and the next quit asks again (A5)', async () => {
    const order: string[] = []
    const confirm: ShutdownStep = { name: 'confirm', unbounded: true, run: async () => { order.push('run:confirm'); return 'keep-open' }, cancelsQuit: (answer) => answer === 'keep-open' }
    const app = harness([step('renderer-flush', order), confirm, step('index-service', order)])
    expect(app.shutdown.request()).toBe('hold')
    await settle()
    expect(order).toEqual(['run:renderer-flush', 'run:confirm'])
    expect(app.finish).not.toHaveBeenCalled()
    expect(app.events).toContain('app.shutdown_cancelled')
    expect(app.cancelled).toHaveBeenCalledTimes(1)
    expect(app.shutdown.request()).toBe('hold')
    await settle()
    expect(order.filter((entry) => entry === 'run:confirm')).toHaveLength(2)
  })

  it('a confirm step that answers quit lets the shutdown finish (A5)', async () => {
    const order: string[] = []
    const confirm: ShutdownStep = { name: 'confirm', unbounded: true, run: async () => 'quit', cancelsQuit: (answer) => answer === 'keep-open' }
    const app = harness([step('renderer-flush', order), confirm, step('index-service', order)])
    app.shutdown.request()
    await settle()
    expect(order).toEqual(['run:renderer-flush', 'run:index-service'])
    expect(app.finish).toHaveBeenCalledWith('flushed')
    expect(app.cancelled).not.toHaveBeenCalled()
  })

  it('forces the exit when the quit does not reach Electron\'s quit event in time', async () => {
    const app = harness([])
    app.shutdown.request()
    await settle()
    app.fire(3_000)
    expect(app.forceExit).toHaveBeenCalledTimes(1)
    expect(app.events.slice(-2)).toEqual(['app.shutdown_quit_timeout', 'force-exit'])
  })

  it('leaves the exit alone once the quit went through', async () => {
    const app = harness([])
    app.shutdown.request()
    await settle()
    app.shutdown.quitting()
    app.fire(3_000)
    expect(app.forceExit).not.toHaveBeenCalled()
  })
})

describe('a window that could not save (A5)', () => {
  it('counts only a window that answered it could not save, not one that ran past its deadline', () => {
    expect(rendererFlushRefused({ ok: true })).toBe(false)
    expect(rendererFlushRefused({ ok: false, timedOut: true })).toBe(false)
    expect(rendererFlushRefused({ ok: false, timedOut: false })).toBe(true)
  })

  it('closes a window after a clean flush or a late one without asking, and asks after a refusal: Keep open leaves it open (M1)', async () => {
    const ask = vi.fn(async (): Promise<'quit' | 'keep-open'> => 'keep-open')
    expect(await windowMayCloseAfterFlush({ ok: true }, ask)).toBe(true)
    expect(await windowMayCloseAfterFlush({ ok: false, timedOut: true }, ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(await windowMayCloseAfterFlush({ ok: false }, ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(await windowMayCloseAfterFlush({ ok: false }, async () => 'quit')).toBe(true)
  })
})
