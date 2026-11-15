import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'

/**
 * Waits on the event a test expects, not on the clock (TEST-WAITS, docs/testing-strategy.md). None of
 * these has a deadline of its own: the test's timeout bounds the wait, so a loaded machine makes the
 * test slower, never wrong, and a wait that never ends fails as a timeout that gate-why names.
 */

/** Resolves once `child` has exited, at once when it already has. */
export async function childExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await once(child, 'exit')
}

/**
 * Resolves once `path` exists and, given `text`, holds it. It checks every 20 ms: an fs.watch stream
 * on macOS starts after watch() returns, so a write in that gap is never announced.
 */
export function fileHolds(path: string, text = ''): Promise<void> {
  return until(() => existsSync(path) && (!text || readFileSync(path, 'utf8').includes(text)))
}

/**
 * undici finishes an aborted request one timer turn later and, on the pinned node, redials the origin if the
 * server is gone by then; the socket guard would blame that dial on whichever test runs next. A test that
 * aborted a request awaits this while its server still listens.
 */
export function abortedRequestFinished(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * For a condition no event announces, such as a process that is not this test's child ending:
 * checks it every `everyMs` until it holds.
 */
export async function until(condition: () => boolean, everyMs = 20): Promise<void> {
  while (!condition()) await new Promise((resolve) => setTimeout(resolve, everyMs))
}
