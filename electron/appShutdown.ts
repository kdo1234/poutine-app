import { errorMessage } from '../src/domain/errors'
import type { poutineElectronLogger } from './logger'

/**
 * The app's one shutdown (QUIT-HANG). Every quit reaches Electron's `before-quit`: Cmd-Q, the
 * menu, Dock and menu-bar Quit, logout, a managed dev restart and a termination signal (Electron
 * turns a termination signal into `app.quit()`). The first one starts the shutdown and
 * holds the quit; it runs the flush steps in order, each logged, under one deadline, then
 * `finish` (stop the helpers, quit). Until the steps are done every further quit is held too, so
 * a second Cmd-Q never closes the windows under a flush that is still saving (STORE-4).
 *
 * The deadline never cuts an `unbounded` step (the vault writes already queued): a write that
 * is slow is waited for, logged every `progressMs`, and one the deadline reaches before it
 * started still runs. Only the bounded steps after it are skipped. The quit then waits for a
 * slow disk rather than drop a save the user made.
 *
 * Two more bounds follow `finish`: when the quit has not reached Electron's `quit` event within
 * `quitGraceMs` (a window that would not close), `forceExit` ends it; from `quit` on, main arms
 * the exit watchdog (`armExitWatchdog`, electron/processSupervisor.ts) for Chromium's own
 * teardown, which can wait for good on a Keychain read no one answers.
 */

export type ShutdownStep = {
  name: string
  run: () => Promise<unknown>
  unbounded?: boolean
  /** Only for an unbounded step (it may show a dialog): true cancels the whole shutdown, so the app keeps running. */
  cancelsQuit?: (result: unknown) => boolean | Promise<boolean>
}

export type ShutdownOutcome = 'flushed' | 'deadline'

type ShutdownLog = Pick<typeof poutineElectronLogger, 'info' | 'warn'>

export type AppShutdownOptions = {
  steps: readonly ShutdownStep[]
  /** The bounded steps together get this long; then `finish` runs, after any unbounded step. */
  deadlineMs: number
  /** While an unbounded step runs, it is logged this often. */
  progressMs: number
  /** After `finish`, the quit gets this long to reach `quitting()`, else `forceExit`. */
  quitGraceMs: number
  finish: (outcome: ShutdownOutcome) => void
  /** A step cancelled the quit (the shutdown is idle again). */
  cancelled?: () => void
  forceExit: () => void
  log: ShutdownLog
  now?: () => number
  setTimer?: (run: () => void, ms: number) => { cancel(): void }
}

/** `hold`: keep this quit from going ahead (the shutdown runs, or just started). `proceed`: the steps are done; let it quit. */
export type ShutdownRequest = 'hold' | 'proceed'

function defaultTimer(run: () => void, ms: number) {
  const timer = setTimeout(run, ms)
  return { cancel: () => clearTimeout(timer) }
}

export function createAppShutdown(options: AppShutdownOptions) {
  const now = options.now ?? Date.now
  const setTimer = options.setTimer ?? defaultTimer
  const { log } = options
  let state: 'idle' | 'running' | 'finished' | 'quitting' = 'idle'
  let quitGrace: { cancel(): void } | null = null

  function finish(outcome: ShutdownOutcome, startedAt: number) {
    if (state !== 'running') return
    state = 'finished'
    log.info('app.shutdown_complete', { outcome, elapsedMs: now() - startedAt })
    quitGrace = setTimer(() => {
      if (state !== 'finished') return
      log.warn('app.shutdown_quit_timeout', { quitGraceMs: options.quitGraceMs })
      options.forceExit()
    }, options.quitGraceMs)
    options.finish(outcome)
  }

  async function runStep(step: ShutdownStep): Promise<boolean> {
    const stepStartedAt = now()
    const progress: { timer: { cancel(): void } | null } = { timer: null }
    const logProgress = () => {
      log.info('app.shutdown_waiting', { step: step.name, elapsedMs: now() - stepStartedAt })
      progress.timer = setTimer(logProgress, options.progressMs)
    }
    if (step.unbounded) progress.timer = setTimer(logProgress, options.progressMs)
    let outcome: 'done' | 'failed' = 'done'
    let cancel = false
    try {
      const result = await step.run()
      cancel = step.cancelsQuit ? await step.cancelsQuit(result) : false
    } catch (error: unknown) {
      outcome = 'failed'
      log.warn('app.shutdown_step_failed', { step: step.name, message: errorMessage(error) })
    } finally {
      progress.timer?.cancel()
    }
    log.info('app.shutdown_step', { step: step.name, outcome, elapsedMs: now() - stepStartedAt })
    return cancel
  }

  function cancelShutdown(stepName: string) {
    state = 'idle'
    log.warn('app.shutdown_cancelled', { step: stepName })
    options.cancelled?.()
  }

  async function runSteps(startedAt: number) {
    let deadlineHit = false
    let onDeadline = () => {}
    const deadlineReached = new Promise<void>((resolve) => { onDeadline = resolve })
    const deadline = setTimer(() => {
      deadlineHit = true
      onDeadline()
    }, options.deadlineMs)
    try {
      for (const step of options.steps) {
        if (deadlineHit) {
          // Past the deadline only the unbounded steps still run.
          if (step.unbounded && await runStep(step)) return cancelShutdown(step.name)
          continue
        }
        const run = runStep(step)
        if (step.unbounded) {
          if (await run) return cancelShutdown(step.name)
          continue
        }
        await Promise.race([run, deadlineReached])
        if (deadlineHit) log.warn('app.shutdown_deadline', { deadlineMs: options.deadlineMs, pendingStep: step.name })
      }
    } finally {
      deadline.cancel()
    }
    finish(deadlineHit ? 'deadline' : 'flushed', startedAt)
  }

  return {
    /** Called from every `before-quit`. */
    request(): ShutdownRequest {
      if (state === 'finished' || state === 'quitting') return 'proceed'
      if (state === 'running') return 'hold'
      state = 'running'
      log.info('app.shutdown_start', { steps: options.steps.map((step) => step.name), deadlineMs: options.deadlineMs })
      void runSteps(now()).catch((error: unknown) => { log.warn('app.shutdown_finish_failed', { message: errorMessage(error) }) })
      return 'hold'
    },
    /** Electron's `quit` event: the quit went through, so the grace timer stands down. */
    quitting() {
      state = 'quitting'
      quitGrace?.cancel()
      quitGrace = null
    },
  }
}

/** One window's flush answer: `ok` false is either a window that ran past its deadline (`timedOut`) or one that answered it could not save. */
export type RendererFlushResult = { ok: boolean; timedOut?: boolean }

/**
 * A window answered that it could not save (a write failed, a panel's draft cannot be saved). A window that only ran past the
 * deadline is not a loss we can see: its queued vault writes still land, so neither a quit nor a window close asks about it.
 */
export function rendererFlushRefused(result: RendererFlushResult): boolean {
  return !result.ok && !result.timedOut
}

/** Whether a window may close after its flush: a refusal asks first, and "keep-open" (the default) leaves the window and its edits alone. */
export async function windowMayCloseAfterFlush(result: RendererFlushResult, ask: () => Promise<'quit' | 'keep-open'>): Promise<boolean> {
  if (!rendererFlushRefused(result)) return true
  return (await ask()) === 'quit'
}
