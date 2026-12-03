import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { slashPath } from '../../src/domain/vaultPathIdentity'

// What a failing Electron e2e test keeps (docs/testing-strategy.md "Electron e2e failure capture"):
// a Playwright trace of each app window, the tail of the app's main-process log and why the
// renderer died, if it did. The harness records one handle per launched app; the fixture in
// tests/electron/electronTest.ts writes the files under the test's output folder
// (test-results/electron/<test>/) only when the test failed.

const crashEvent = /render[-_]process[-_]gone|child[-_]process[-_]gone|window_unresponsive/iu
// The app logs an event on one line and its details (ref, reasonCode, exitCode) on the next ones.
const detailLines = 3
// eslint-disable-next-line no-control-regex -- the app's console logger colours its lines with ANSI escapes
const ansiColour = /\u001b\[[0-9;]*m/gu

export type AppCaptureSource = {
  label: string
  /** The app's stdout and stderr lines. */
  logs: string[]
  profileDir: string
  /** Set by the page's 'crash' event. */
  pageCrashed: boolean
  /** Where the harness wrote the stopped trace; undefined when tracing never started. */
  traceFile?: string
}

/** The log lines that say a window's renderer or a helper process died, each with the details that follow it (the reason code). */
export function crashReasonLines(lines: string[]): string[] {
  const plain = lines.map((line) => line.replace(ansiColour, ''))
  return plain.flatMap((line, index) => (crashEvent.test(line) ? plain.slice(index, index + 1 + detailLines) : []))
}

/** The last `count` lines of every `.log` file in the profile (the app's persisted main-process log). */
function profileLogTails(profileDir: string, count = 200): Array<{ name: string; text: string }> {
  const logs: Array<{ name: string; text: string }> = []
  const stack = [profileDir]
  while (stack.length > 0) {
    const dir = stack.pop() as string
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) stack.push(path)
      else if (entry.name.endsWith('.log')) logs.push({ name: slashPath(path.slice(profileDir.length + 1)), text: readFileSync(path, 'utf8').split('\n').slice(-count).join('\n') })
    }
  }
  return logs.sort((a, b) => a.name.localeCompare(b.name))
}

/** The files a failed test keeps for one app: name -> text. */
export function failureReportFiles(source: AppCaptureSource): Record<string, string> {
  const tails = profileLogTails(source.profileDir)
  const reasons = crashReasonLines([...source.logs, ...tails.flatMap((tail) => tail.text.split('\n'))])
  const verdict = reasons.length > 0 || source.pageCrashed
    ? `${source.pageCrashed ? 'The page emitted a crash event.\n' : ''}${reasons.join('\n')}\n`
    : 'No render-process-gone, child-process-gone or unresponsive line in the app log, and no page crash event.\n'
  return {
    [`${source.label}-main-log-tail.txt`]: [`== stdout + stderr (${source.logs.length} lines, last 200)`, ...source.logs.slice(-200), ...tails.flatMap((tail) => [`== ${tail.name} (last 200 lines)`, tail.text])].join('\n') + '\n',
    [`${source.label}-renderer-crash.txt`]: verdict,
  }
}

/** Writes the report files into `dir`; returns their paths. */
export function writeFailureReport(dir: string, source: AppCaptureSource): string[] {
  mkdirSync(dir, { recursive: true })
  return Object.entries(failureReportFiles(source)).map(([name, text]) => {
    const path = join(dir, name)
    writeFileSync(path, text)
    return path
  })
}
