import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import type { WorkspaceObject } from '../domain/types'
import { platformApi } from '../platform/platformApi'
import { WorkspaceErrorBoundary } from '../components/WorkspaceErrorBoundary'
import { saveObjectThroughBoundary } from '../services/vaultSaveBoundary'
import { createTestVault } from '../test/testVaultFactory'
import { activeInvariantMonitor, startInvariantMonitors, type InvariantMonitorOptions } from './devInvariants'
import { emitInvariantProbe } from '../platform/invariantProbe'
import { at } from '../test/at';

// Each invariant monitor fires on a seeded known-bad scenario and stays quiet on the
// matching good one (red → green: remove a monitor and its "reports" case fails).

const quiet: InvariantMonitorOptions = {
  checks: { blank: false, idle: false, errors: false, commits: false },
  tickMs: 60_000,
  recordDiagnostics: false,
  mainBridge: null,
}

function monitorWith(options: InvariantMonitorOptions) {
  return startInvariantMonitors({ ...quiet, ...options, checks: { ...quiet.checks, ...options.checks } })
}

function task(id: string, name: string): WorkspaceObject {
  return { id, name, status: 'open', urgent: false, createdAt: '2026-05-11T10:00:00.000Z', updatedAt: '2026-05-11T10:00:00.000Z' } as unknown as WorkspaceObject
}

function note(id: string, body: string, createdAt = '2026-05-11T10:00:00.000Z'): WorkspaceObject {
  return { id, body, people: [], createdAt, updatedAt: createdAt } as unknown as WorkspaceObject
}

/** The idle check reads Date.now(): a test moves the clock past the activity window instead of waiting it out. */
const passTime = (ms: number) => vi.setSystemTime(Date.now() + ms)

afterEach(() => {
  vi.useRealTimers()
  activeInvariantMonitor()?.stop()
  Reflect.deleteProperty(window, '__poutineInvariantViolations')
  Reflect.deleteProperty(window, 'poutine')
})

describe('invariant 1: no blank object over an object with content', () => {
  it('reports the effce4827 case: a restored tab saves a blank note (new createdAt) over the existing file', async () => {
    const vault = createTestVault({ rootAlias: '/vault' })
    vault.installElectronApi()
    vault.writeObject('note', note('note_00000001', 'Launch checklist'))
    const monitor = monitorWith({ checks: { blank: true } })
    await platformApi()!.listMarkdown!('/vault')
    // The old save path: an object the vault was not known to hold, saved as a plain update.
    await saveObjectThroughBoundary('/vault', 'note', note('note_00000001', '', '2026-09-27T23:04:55.000Z'))
    const violations = monitor.violations()
    expect(violations.map((violation) => violation.invariant)).toEqual(['blank-overwrite'])
    expect(at(violations, 0).message).toMatch(/note\/note_00000001\.md: an existing note was replaced with a blank note/u)
  })

  it('is quiet when a person clears a note they have open (same createdAt) and on ordinary edits', async () => {
    const vault = createTestVault({ rootAlias: '/vault' })
    vault.installElectronApi()
    vault.writeObject('note', note('note_00000001', 'Launch checklist'))
    const monitor = monitorWith({ checks: { blank: true } })
    await platformApi()!.listMarkdown!('/vault')
    await saveObjectThroughBoundary('/vault', 'note', note('note_00000001', 'Launch checklist, edited'))
    await saveObjectThroughBoundary('/vault', 'note', note('note_00000001', ''))
    expect(monitor.violations()).toEqual([])
  })
})

describe('invariant 2: no vault writes while idle', () => {
  it('reports a self-feeding write → change event → write loop once startup has settled', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const vault = createTestVault({ rootAlias: '/vault' })
    const api = vault.installElectronApi()
    const monitor = monitorWith({ checks: { idle: true }, startupGraceMs: 0, activityWindowMs: 50 })
    let loops = 0
    let looped = () => {}
    const loopEnded = new Promise<void>((resolve) => { looped = resolve })
    // The HANG class: every write is echoed as a change, and the echo triggers another write.
    const off = api.onVaultChanged(() => {
      if (loops++ < 5) void platformApi()!.appendFile!('/vault/logs/activity.log', 'x\n')
      else looped()
    })
    passTime(80)
    await platformApi()!.appendFile!('/vault/logs/activity.log', 'start\n')
    await loopEnded
    off()
    const violations = monitor.violations()
    expect(violations.map((violation) => violation.invariant)).toEqual(['idle-write'])
    expect(at(violations, 0).details.repeats).toBeGreaterThan(1)
  })

  it('is quiet for writes right after input, sync or a job, and for the diagnostics log', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const vault = createTestVault({ rootAlias: '/vault' })
    vault.installElectronApi()
    const monitor = monitorWith({ checks: { idle: true }, startupGraceMs: 0, activityWindowMs: 50 })
    passTime(80)
    await platformApi()!.appendFile!('/vault/.poutine/diagnostics/runtime-debug.jsonl', '{}\n')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    await platformApi()!.writeFile!('/vault/note/note_00000001.md', serializeWorkspaceObject('note', note('note_00000001', 'Typed'), { preserveUnknownFrom: null }))
    passTime(80)
    emitInvariantProbe({ type: 'activity', source: 'scheduled-job' })
    await platformApi()!.appendFile!('/vault/logs/activity.log', 'job\n')
    expect(monitor.violations()).toEqual([])
  })
})

describe('invariant 3: no uncaught errors, unhandled rejections or error-boundary trips', () => {
  it('reports each', () => {
    const monitor = monitorWith({ checks: { errors: true } })
    window.dispatchEvent(new ErrorEvent('error', { message: 'prepare on a closed database', error: new Error('prepare on a closed database') }))
    const rejection = new Event('unhandledrejection') as Event & { reason?: unknown }
    rejection.reason = new Error('index write failed')
    window.dispatchEvent(rejection)
    function Broken(): never {
      throw new Error('planted render failure')
    }
    const { unmount } = render(<WorkspaceErrorBoundary region="workspace-panels" onReloadIndex={() => undefined}><Broken /></WorkspaceErrorBoundary>, {
      // The boundary catches the planted error on purpose: React's default report would reach the worker's console and window error handlers.
      onCaughtError: () => undefined,
    })
    unmount()
    expect(monitor.violations().map((violation) => `${violation.invariant}: ${violation.message}`)).toEqual([
      'uncaught-error: prepare on a closed database',
      'unhandled-rejection: index write failed',
      'error-boundary: the workspace-panels error boundary caught: planted render failure',
    ])
  })

  it('ignores the benign ResizeObserver loop report', () => {
    const monitor = monitorWith({ checks: { errors: true } })
    window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.' }))
    expect(monitor.violations()).toEqual([])
  })
})

describe('invariant 4: every changed save is committed (iOS; Electron main counts exact commits)', () => {
  it('reports a save that is never committed, and a failed auto-commit', async () => {
    const vault = createTestVault({ rootAlias: '/vault' })
    vault.installElectronApi()
    vault.writeObject('task', task('task_00000001', 'Before'))
    const monitor = monitorWith({ checks: { commits: true }, commitsObservedHere: true, commitWindowMs: 50 })
    await platformApi()!.listMarkdown!('/vault')
    await saveObjectThroughBoundary('/vault', 'task', task('task_00000001', 'After'))
    emitInvariantProbe({ type: 'commit', root: '/vault', ok: false })
    expect((await monitor.settle()).map((violation) => violation.message)).toEqual([
      'an auto-commit of /vault failed',
      '/vault/task/task_00000001.toml changed but was never committed',
    ])
  })

  it('is quiet when the save is committed, and for a save that changes nothing', async () => {
    const vault = createTestVault({ rootAlias: '/vault' })
    vault.installElectronApi()
    vault.writeObject('task', task('task_00000001', 'Before'))
    const monitor = monitorWith({ checks: { commits: true }, commitsObservedHere: true, commitWindowMs: 50 })
    await platformApi()!.listMarkdown!('/vault')
    await saveObjectThroughBoundary('/vault', 'task', task('task_00000001', 'After'))
    emitInvariantProbe({ type: 'commit', root: '/vault', ok: true })
    const unchanged = vault.readFile('task/task_00000001.toml')
    await platformApi()!.writeFile!('/vault/task/task_00000001.toml', unchanged)
    expect(await monitor.settle()).toEqual([])
  })
})

describe('reporting', () => {
  it('exposes violations on window.__poutineInvariantViolations and merges Electron main violations', async () => {
    const mainViolation = { id: 'main-1-1', invariant: 'save-commit' as const, message: 'x changed but was never committed', at: '', process: 'main' as const, details: {} }
    let deliver: (violation: typeof mainViolation) => void = () => undefined
    const monitor = monitorWith({
      checks: { errors: true },
      mainBridge: { enabled: true, settle: async () => [mainViolation], onViolation: (callback) => { deliver = callback; return () => undefined } },
    })
    deliver(mainViolation)
    window.dispatchEvent(new ErrorEvent('error', { message: 'boom' }))
    const all = await monitor.settle()
    expect(all.map((violation) => violation.id)).toEqual(['main-1-1', 'renderer-1'])
    expect((window as unknown as { __poutineInvariantViolations: unknown[] }).__poutineInvariantViolations).toHaveLength(2)
  })
})
