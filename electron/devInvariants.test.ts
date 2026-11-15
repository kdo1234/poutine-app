import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runGit } from './commandRunner'
import { gitBlobId } from './agentRunGit'
import { createMainInvariantMonitor, headCommitFiles, headFileBlob, mainInvariantMonitorsRequested, type MainInvariantMonitor, type MainInvariantMonitorOptions } from './devInvariants'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// Electron main's invariant monitors fire on seeded known-bad scenarios and stay quiet on
// the good ones (red → green: remove a check and its "reports" case fails).

const note = (body: string, createdAt = '2026-05-11T10:00:00.000Z') => `+++
format = "poutine.note.v1"
id = "note_00000001"
createdAt = ${createdAt}
updatedAt = 2026-05-11T10:06:00.000Z
+++
${body}
`

let root = ''
let monitor: MainInvariantMonitor | null = null

function vaultWithNote(body = 'Launch checklist') {
  root = temp.make('poutine-main-invariants-')
  mkdirSync(join(root, 'note'), { recursive: true })
  writeFileSync(join(root, 'note', 'note_00000001.md'), note(body))
  return join(root, 'note', 'note_00000001.md')
}

/** A commit that recorded `content` for each of `paths`. */
const committed = (content: string, ...paths: string[]) => async () => paths.map((path) => ({ path, blob: gitBlobId(content) }))

function start({ headFileBlob: headBlob = (at: string, path: string) => headFileBlob(runGit, at, path), ...options }: MainInvariantMonitorOptions & { headFileBlob?: (root: string, path: string) => Promise<string | null> } = {}) {
  const ipc = { sync: new Map<string, (event: { returnValue: unknown }) => void>(), handlers: new Map<string, () => unknown>() }
  monitor = createMainInvariantMonitor({
    enabled: true,
    logger: { warn: () => undefined },
    headFileBlob: headBlob,
    processHandlers: false,
    ipcMain: { on: (channel, listener) => ipc.sync.set(channel, listener as never), handle: (channel, listener) => ipc.handlers.set(channel, listener as never) },
    options: { commitWindowMs: 30, tickMs: 60_000, ...options },
  })
  return { monitor, ipc }
}

afterEach(() => {
  monitor?.stop()
  monitor = null
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

describe('Electron main invariant monitors', () => {
  it('run in e2e/dev:temp (POUTINE_INVARIANTS=1) and electron-vite dev, never in a packaged app', () => {
    expect(mainInvariantMonitorsRequested({ POUTINE_INVARIANTS: '1' }, false)).toBe(true)
    expect(mainInvariantMonitorsRequested({ ELECTRON_RENDERER_URL: 'http://localhost:5173' }, false)).toBe(true)
    expect(mainInvariantMonitorsRequested({}, false)).toBe(false)
    expect(mainInvariantMonitorsRequested({ POUTINE_INVARIANTS: '1' }, true)).toBe(false)
  })

  it('answers the preload whether they run, and are a no-op when disabled', async () => {
    const ipc = new Map<string, (event: { returnValue: unknown }) => void>()
    const disabled = createMainInvariantMonitor({ enabled: false, logger: { warn: () => undefined }, headFileBlob: () => Promise.resolve(null), ipcMain: { on: (channel, listener) => ipc.set(channel, listener as never), handle: () => undefined } })
    const event = { returnValue: undefined as unknown }
    ipc.get('invariants:enabled')?.(event)
    expect(event.returnValue).toBe(false)
    const path = vaultWithNote()
    disabled.beforeTextWrite(root, path, '')
    expect(await disabled.settle()).toEqual([])
  })

  it('reports a blank object written over an object with content (invariant 2)', async () => {
    const path = vaultWithNote()
    const { monitor } = start()
    monitor.beforeTextWrite(root, path, note('', '2026-09-27T23:04:55.000Z'))
    expect(monitor.violations().map((violation) => `${violation.invariant}: ${violation.message}`)).toEqual([
      'blank-overwrite: note/note_00000001.md: an existing note was replaced with a blank note (createdAt 2026-05-11T10:00:00.000Z → 2026-09-27T23:04:55.000Z)',
    ])
  })

  it('reports a changed write that is never committed, and one committed more times than written (invariant 6)', async () => {
    const path = vaultWithNote()
    const { monitor } = start()
    monitor.beforeTextWrite(root, path, note('Edited once'))
    const lost = await monitor.settle()
    expect(lost.map((violation) => violation.message)).toEqual(['note/note_00000001.md changed but was never committed'])

    monitor.beforeTextWrite(root, path, note('Edited twice'))
    await monitor.afterCommit(root, committed(note('Edited twice'), 'note/note_00000001.md'))
    await monitor.afterCommit(root, committed(note('Edited twice'), 'note/note_00000001.md'))
    const extra = await monitor.settle()
    expect(extra.at(-1)?.message).toBe('note/note_00000001.md was committed 2 times for 1 write(s)')
  })

  it('does not count a commit that recorded the file before the write (a first snapshot racing a write at launch)', async () => {
    const path = vaultWithNote()
    const { monitor } = start()
    monitor.beforeTextWrite(root, path, note('Migrated at launch'))
    // The vault's first snapshot staged the file's earlier content just before the write landed…
    await monitor.afterCommit(root, committed(note('Launch checklist'), 'note/note_00000001.md', 'task/other.toml'))
    expect((await monitor.settle()).map((violation) => violation.message)).toEqual(['note/note_00000001.md changed but was never committed'])
  })

  it("counts the commit that recorded the write's bytes, however the commit and the write interleaved", async () => {
    const path = vaultWithNote()
    const { monitor } = start()
    monitor.beforeTextWrite(root, path, note('Migrated at launch'))
    await monitor.afterCommit(root, committed(note('Launch checklist'), 'note/note_00000001.md'))
    await monitor.afterCommit(root, committed(note('Migrated at launch'), 'note/note_00000001.md'))
    expect(await monitor.settle()).toEqual([])
  })

  it('counts a write that landed after a snapshot started staging, when the snapshot committed it (listening e2e at launch)', async () => {
    // The vault-open snapshot (main's commitWorkspaceSnapshot) isn't serialized with vault
    // writes: a launch write landed after it had started and before its `git add` read the
    // file, so the snapshot committed the write and the write's own commit found nothing new.
    // Attributing by start time reported that write as never committed.
    const path = vaultWithNote()
    await runGit(root, ['init', '-q'])
    const { monitor } = start()
    const content = note('Rescheduled at launch')
    monitor.beforeTextWrite(root, path, content)
    writeFileSync(path, content)
    await runGit(root, ['add', '--all'])
    await runGit(root, ['-c', 'user.name=Poutine', '-c', 'user.email=poutine@example.invalid', 'commit', '-q', '-m', 'snapshot'])
    await monitor.afterCommit(root, () => headCommitFiles(runGit, root))
    // The write's own autocommit: nothing is left to stage, so it makes no commit.
    await runGit(root, ['add', '--', 'note/note_00000001.md'])
    expect((await runGit(root, ['diff', '--cached', '--quiet'])).code).toBe(0)
    expect(await monitor.settle()).toEqual([])
  })

  describe('a write no commit recorded, against what HEAD records', () => {
    const identity = ['-c', 'user.name=Poutine', '-c', 'user.email=poutine@example.invalid']
    async function commitAll(message: string) {
      await runGit(root, ['add', '--all'])
      await runGit(root, [...identity, 'commit', '-q', '-m', message])
    }

    it('is not lost when it put back the bytes HEAD records: a delete and its Undo left the commit nothing to record', async () => {
      const path = vaultWithNote()
      await runGit(root, ['init', '-q'])
      await commitAll('first')
      const { monitor } = start()
      const content = readFileSync(path, 'utf8')
      rmSync(path)
      monitor.beforeTextWrite(root, path, content)
      writeFileSync(path, content)
      await runGit(root, ['add', '--', 'note/note_00000001.md'])
      expect((await runGit(root, ['diff', '--cached', '--quiet'])).code).toBe(0)
      expect(await monitor.settle()).toEqual([])
    })

    it.each([
      ['the delete was committed, so HEAD has no such file', async (path: string) => {
        rmSync(path)
        await commitAll('deleted')
        return note('Launch checklist')
      }],
      ['HEAD records other bytes', async () => note('Edited, never committed')],
    ])('is reported when %s', async (_name, prepare) => {
      const path = vaultWithNote()
      await runGit(root, ['init', '-q'])
      await commitAll('first')
      const { monitor } = start()
      const content = await prepare(path)
      monitor.beforeTextWrite(root, path, content)
      writeFileSync(path, content)
      expect((await monitor.settle()).map((violation) => violation.message)).toEqual(['note/note_00000001.md changed but was never committed'])
    })

    it('is reported when git cannot answer', async () => {
      const path = vaultWithNote()
      const { monitor } = start({ headFileBlob: () => Promise.reject(new Error('git is gone')) })
      monitor.beforeTextWrite(root, path, note('Edited'))
      expect((await monitor.settle()).map((violation) => violation.message)).toEqual(['note/note_00000001.md changed but was never committed'])
    })
  })

  it('reads the files of the HEAD commit with their blob ids, leaving deletions out', async () => {
    const path = vaultWithNote()
    await runGit(root, ['init', '-q'])
    const identity = ['-c', 'user.name=Poutine', '-c', 'user.email=poutine@example.invalid']
    mkdirSync(join(root, 'task'), { recursive: true })
    writeFileSync(join(root, 'task', 'a b.toml'), 'id = "task_a"\n')
    await runGit(root, ['add', '--all'])
    await runGit(root, [...identity, 'commit', '-q', '-m', 'first'])
    expect(await headCommitFiles(runGit, root)).toEqual([
      { path: 'note/note_00000001.md', blob: gitBlobId(note('Launch checklist')) },
      { path: 'task/a b.toml', blob: gitBlobId('id = "task_a"\n') },
    ])
    writeFileSync(path, note('Edited'))
    rmSync(join(root, 'task', 'a b.toml'))
    await runGit(root, ['add', '--all'])
    await runGit(root, [...identity, 'commit', '-q', '-m', 'second'])
    expect(await headCommitFiles(runGit, root)).toEqual([{ path: 'note/note_00000001.md', blob: gitBlobId(note('Edited')) }])
  })

  it('is quiet when every changed write is committed once, and for writes that change nothing', async () => {
    const path = vaultWithNote()
    const { monitor } = start()
    monitor.beforeTextWrite(root, path, note('Edited'))
    monitor.beforeTextWrite(root, path, note('Edited again'))
    await monitor.afterCommit(root, committed(note('Edited again'), 'note/note_00000001.md', 'task/other.toml'))
    monitor.beforeTextWrite(root, path, note('Launch checklist'))
    await monitor.afterCommit(root, committed(note('Launch checklist'), 'note/note_00000001.md'))
    writeFileSync(path, note('Launch checklist'))
    monitor.beforeTextWrite(root, path, note('Launch checklist'))
    expect(await monitor.settle()).toEqual([])
  })

  it('serves settle over IPC for the renderer (window.poutine.invariantMonitors.settle)', async () => {
    const path = vaultWithNote()
    const { monitor, ipc } = start()
    monitor.beforeTextWrite(root, path, '')
    const settled = await ipc.handlers.get('invariants:settle')?.() as Array<{ invariant: string; process: string }>
    expect(settled.map((violation) => [violation.process, violation.invariant])).toEqual([['main', 'blank-overwrite'], ['main', 'save-commit']])
  })
})
