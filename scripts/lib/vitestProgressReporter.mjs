// A vitest reporter for the commit gate (scripts/gate.mjs, scripts/lib/vitestWatch.mjs): it appends
// one JSON line per event to the file named by POUTINE_GATE_PROGRESS as the run goes, so the gate
// knows each finished file's result even when vitest crashes, hangs or is stopped before it writes
// its JSON report. Events: `plan` (every file the run will start, and this vitest's pid), `queued`
// (a worker took the file: it is importing), `collected` (imported, its tests known), `start` and
// `end` of a file, and `diagnosed` (a stall report written on the gate's request, below).
//
// Stall diagnostics: when the gate's watchdog sees no progress it creates this run's stall folder
// (scripts/lib/vitestWatch.mjs requestStallDiagnostics, stallDiagnosticsDir). This reporter runs in
// vitest's main process and polls for that folder: it writes a Node diagnostic report there, with
// the JS stack of the main thread and of every worker thread (the test files' threads), and adds a
// `diagnosed` event. No signal or NODE_OPTIONS is needed.
//
// Worker deaths (S31f): when a test thread dies (a heap out of memory is ERR_WORKER_OUT_OF_MEMORY),
// vitest's pool hands the thread's error to the running file's task and then crashes on the exit
// that follows with only "Worker exited unexpectedly", so the cause never reaches the log. This
// reporter records every worker thread's `error` event (`worker-error`, and a stderr line) first.
import { createWriteStream, existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { Worker } from 'node:worker_threads'
import { stallDiagnosticsDir } from './vitestWatch.mjs'

const diagnosePollMs = 500
const workerErrorHook = Symbol.for('poutine.vitestWorkerErrorHook')

/**
 * Calls `onError({ code, message })` for every worker thread `error` event in this
 * process, before the worker's own listeners see it; the events themselves are unchanged. One
 * hook per process (the latest `onError` wins). Returns a function that removes it.
 */
export function watchWorkerErrors(onError) {
  const proto = Worker.prototype
  if (!proto[workerErrorHook]) {
    const hadOwnEmit = Object.prototype.hasOwnProperty.call(proto, 'emit')
    const originalEmit = proto.emit
    proto[workerErrorHook] = { onError, restore: () => { if (hadOwnEmit) proto.emit = originalEmit; else delete proto.emit } }
    proto.emit = function emitWithErrorHook(event, ...args) {
      if (event === 'error') {
        const error = args[0]
        try {
          proto[workerErrorHook]?.onError({ code: error?.code ?? null, message: error instanceof Error ? error.message : String(error) })
        } catch {
          // best-effort: A diagnostic never changes what the worker's listeners see.
        }
      }
      return originalEmit.call(this, event, ...args)
    }
  } else {
    proto[workerErrorHook].onError = onError
  }
  return () => {
    proto[workerErrorHook]?.restore()
    delete proto[workerErrorHook]
  }
}

export default class VitestProgressReporter {
  constructor() {
    const path = process.env.POUTINE_GATE_PROGRESS
    // Each line goes out as it happens; a crash can lose at most the line being written.
    this.out = path ? createWriteStream(path, { flags: 'a' }) : null
    this.root = process.cwd()
    this.stallDir = path ? stallDiagnosticsDir(path) : null
    this.poll = this.stallDir ? setInterval(() => this.diagnoseIfAsked(), diagnosePollMs) : null
    this.poll?.unref()
    // Kept for the process's life: a death after the run's end still names its cause.
    watchWorkerErrors((death) => {
      process.stderr.write(`[vitest-progress] a test thread died: ${death.code ? `${death.code} ` : ''}${death.message}\n`)
      this.write({ event: 'worker-error', ...death })
    })
  }

  diagnoseIfAsked() {
    if (!existsSync(this.stallDir)) return
    clearInterval(this.poll)
    try {
      const file = join(this.stallDir, `node-report-${process.pid}.json`)
      process.report.writeReport(file)
      this.write({ event: 'diagnosed', file })
    } catch (error) {
      this.write({ event: 'diagnosed', error: error instanceof Error ? error.message : String(error) })
    }
  }

  write(event) {
    this.out?.write(`${JSON.stringify({ ...event, at: Date.now() })}\n`)
  }

  onTestRunEnd() {
    if (this.poll) clearInterval(this.poll)
    return new Promise((resolve) => (this.out ? this.out.end(resolve) : resolve()))
  }

  file(moduleId) {
    return relative(this.root, moduleId).split(sep).join('/')
  }

  onTestRunStart(specifications) {
    this.write({ event: 'plan', pid: process.pid, files: [...new Set(specifications.map((spec) => this.file(spec.moduleId)))] })
  }

  onTestModuleQueued(testModule) {
    this.write({ event: 'queued', file: this.file(testModule.moduleId), project: testModule.project.name })
  }

  onTestModuleCollected(testModule) {
    this.write({ event: 'collected', file: this.file(testModule.moduleId) })
  }

  onTestModuleStart(testModule) {
    this.write({ event: 'start', file: this.file(testModule.moduleId), project: testModule.project.name })
  }

  onTestModuleEnd(testModule) {
    const counts = { passed: 0, failed: 0, skipped: 0 }
    for (const test of testModule.children.allTests()) {
      const state = test.result().state
      if (state === 'passed') counts.passed += 1
      else if (state === 'failed') counts.failed += 1
      else counts.skipped += 1
    }
    const diagnostic = testModule.diagnostic()
    // `heap` (MB, the test thread's used heap after the file) is there when vitest runs with
    // --logHeapUsage, as the gate does: a thread that grows towards its limit shows here first.
    const heap = typeof diagnostic.heap === 'number' ? { heap: Math.round(diagnostic.heap / 2 ** 20) } : {}
    this.write({ event: 'end', file: this.file(testModule.moduleId), state: testModule.state(), ...counts, ms: Math.round(diagnostic.duration), ...heap })
  }
}
