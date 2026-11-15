// @vitest-environment node
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { MainProcessError } from '../src/platform/mainProcessErrorTypes'
import { attachWindowCrashHandlers, childProcessGoneHandler, crashRecoveryPageUrl, type CrashWindow } from './windowCrashHandlers'
import { installMainProcessErrorLogging } from './logger'
import { redactLogDetails } from '../src/services/logRedaction'

function fakeWindow() {
  const win = new EventEmitter()
  const webContents = Object.assign(new EventEmitter(), { reload: vi.fn(), loadURL: vi.fn(async () => undefined) })
  return { win: Object.assign(win, { isDestroyed: () => false, webContents }) as unknown as CrashWindow & EventEmitter, webContents }
}

function deps() {
  let seq = 0
  return { log: vi.fn(), report: vi.fn<(error: MainProcessError) => void>(), entryUrl: () => 'app://poutine/index.html', nextRef: () => `k2f8-${++seq}` }
}

describe('window crash handlers (OB1)', () => {
  it('logs a renderer crash and reloads once; a second crash shows the recovery screen with Reload and the ref', () => {
    const { win, webContents } = fakeWindow()
    const handlerDeps = deps()
    attachWindowCrashHandlers(win, handlerDeps)
    webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 })
    expect(webContents.reload).toHaveBeenCalledTimes(1)
    expect(handlerDeps.log).toHaveBeenCalledWith('app.window_render_process_gone', { ref: 'k2f8-1', reasonCode: 'crashed', exitCode: 11, count: 1 })
    expect(handlerDeps.report).toHaveBeenCalledWith({ event: 'render_process_gone', ref: 'k2f8-1', reasonCode: 'crashed', exitCode: 11 })
    webContents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 9 })
    expect(webContents.reload).toHaveBeenCalledTimes(1)
    expect(webContents.loadURL).toHaveBeenCalledWith(crashRecoveryPageUrl('k2f8-2', 'app://poutine/index.html'))
    const page = decodeURIComponent(crashRecoveryPageUrl('k2f8-2', 'app://poutine/index.html'))
    expect(page).toContain('Ref k2f8-2')
    expect(page).toContain('location.href=&quot;app://poutine/index.html&quot;')
    webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 })
    expect(handlerDeps.log).toHaveBeenCalledTimes(2)
  })

  it('logs a hung window and a crashed child process with a ref', () => {
    const { win } = fakeWindow()
    const handlerDeps = deps()
    attachWindowCrashHandlers(win, handlerDeps)
    win.emit('unresponsive')
    expect(handlerDeps.report).toHaveBeenCalledWith({ event: 'unresponsive', ref: 'k2f8-1' })
    childProcessGoneHandler(handlerDeps)({}, { type: 'GPU', reason: 'crashed', exitCode: 5 })
    expect(handlerDeps.report).toHaveBeenLastCalledWith({ event: 'child_process_gone', ref: 'k2f8-2', processType: 'GPU', reasonCode: 'crashed', exitCode: 5 })
    // The crash reason survives the redaction owner (13b: a `reason` key is always redacted).
    expect(redactLogDetails(handlerDeps.report.mock.lastCall?.[0])).toMatchObject({ processType: 'GPU', reasonCode: 'crashed' })
    expect(redactLogDetails(handlerDeps.log.mock.lastCall?.[1])).toMatchObject({ reasonCode: 'crashed' })
  })

  it('main-process errors nothing caught are logged and reported with a ref and error class, never the message', () => {
    const target = new EventEmitter()
    const report = vi.fn<(error: MainProcessError) => void>()
    installMainProcessErrorLogging(target as unknown as NodeJS.Process, { nextRef: () => 'k2f8-7', report })
    target.emit('unhandledRejection', new TypeError('secret path /Users/someone'))
    expect(report).toHaveBeenCalledWith({ event: 'unhandled_rejection', ref: 'k2f8-7', errorClass: 'TypeError' })
    target.emit('uncaughtException', new Error('boom'))
    expect(report).toHaveBeenLastCalledWith({ event: 'uncaught_exception', ref: 'k2f8-7', errorClass: 'Error' })
  })
})
