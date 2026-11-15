import { describe, expect, it } from 'vitest'
import { IndexDispatcher, type ReaderPort, type WriterPort } from './dispatcher'
import type { IndexReadOutcome, WriterCommand } from '../../src/services/deviceIndex/protocol'
import { at } from '../../src/test/at';

/** A reader whose reads finish when the test says so. */
function controlledReader(name: string, log: string[]) {
  const running: Array<{ op: string; finish: (value?: unknown) => void }> = []
  const reader: ReaderPort = {
    read(op) {
      log.push(`${name}:start:${op}`)
      return new Promise<IndexReadOutcome>((resolve) => {
        running.push({ op, finish: (value = op) => { log.push(`${name}:end:${op}`); resolve({ ok: true, value }) } })
      })
    },
    async open(path) { log.push(`${name}:open:${path}`) },
  }
  return { reader, running }
}

function recordingWriter(log: string[], walFrames: () => number): WriterPort & { commands: WriterCommand[] } {
  const commands: WriterCommand[] = []
  return {
    commands,
    async call(command) {
      commands.push(command)
      log.push(`writer:${command.type}${command.type === 'checkpoint' ? `:${command.mode}` : ''}`)
      if (command.type === 'checkpoint') return { busy: false, log: 0, checkpointed: 0 }
      return { vaultId: 'vault_a', walFrames: walFrames(), changed: [] }
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('index service dispatcher', () => {
  it('runs reads on idle readers in arrival order, at most one per reader', async () => {
    const log: string[] = []
    const a = controlledReader('a', log)
    const b = controlledReader('b', log)
    const dispatcher = new IndexDispatcher({ readers: [a.reader, b.reader], writer: recordingWriter(log, () => 0), walFrameLimit: 100 })
    const reads = ['one', 'two', 'three'].map((op, id) => dispatcher.read({ client: 'w1', id, op, args: [], scope: 'vault_a' }))
    await flush()
    expect(log).toEqual(['a:start:one', 'b:start:two'])
    at(a.running, 0).finish()
    await expect(reads[0]).resolves.toEqual({ ok: true, value: 'one' })
    await flush()
    expect(log.at(-1)).toBe('a:start:three')
    at(b.running, 0).finish()
    at(a.running, 1).finish()
    await expect(Promise.all(reads)).resolves.toEqual([{ ok: true, value: 'one' }, { ok: true, value: 'two' }, { ok: true, value: 'three' }])
  })

  it('cancels a superseded read: a queued one never runs, a running one drops its answer', async () => {
    const log: string[] = []
    const a = controlledReader('a', log)
    const dispatcher = new IndexDispatcher({ readers: [a.reader], writer: recordingWriter(log, () => 0), walFrameLimit: 100 })
    const running = dispatcher.read({ client: 'w1', id: 1, op: 'list-v1', args: [], scope: 'vault_a', supersedes: 'tasks' })
    const queued = dispatcher.read({ client: 'w1', id: 2, op: 'list-v2', args: [], scope: 'vault_a', supersedes: 'tasks' })
    // Another window's read with the same key is its own.
    const other = dispatcher.read({ client: 'w2', id: 1, op: 'other', args: [], scope: 'vault_a', supersedes: 'tasks' })
    const latest = dispatcher.read({ client: 'w1', id: 3, op: 'list-v3', args: [], scope: 'vault_a', supersedes: 'tasks' })
    await expect(running).resolves.toMatchObject({ ok: false, reason: 'cancelled' })
    await expect(queued).resolves.toMatchObject({ ok: false, reason: 'cancelled' })
    at(a.running, 0).finish()
    await flush()
    at(a.running, 1).finish()
    await flush()
    at(a.running, 2).finish()
    await expect(other).resolves.toEqual({ ok: true, value: 'other' })
    await expect(latest).resolves.toEqual({ ok: true, value: 'list-v3' })
    expect(log.filter((line) => line.includes(':start:'))).toEqual(['a:start:list-v1', 'a:start:other', 'a:start:list-v3'])
    expect(dispatcher.stats.readsCancelled).toBe(2)
  })

  it('cancels by id and drops a closed client\'s reads', async () => {
    const log: string[] = []
    const a = controlledReader('a', log)
    const dispatcher = new IndexDispatcher({ readers: [a.reader], writer: recordingWriter(log, () => 0), walFrameLimit: 100 })
    void dispatcher.read({ client: 'w1', id: 1, op: 'first', args: [], scope: 'vault_a' })
    const second = dispatcher.read({ client: 'w1', id: 2, op: 'second', args: [], scope: 'vault_a' })
    const third = dispatcher.read({ client: 'w2', id: 1, op: 'third', args: [], scope: 'vault_a' })
    dispatcher.cancel('w1', 2)
    dispatcher.cancelClient('w2')
    await expect(second).resolves.toMatchObject({ ok: false, reason: 'cancelled' })
    await expect(third).resolves.toMatchObject({ ok: false, reason: 'cancelled' })
    at(a.running, 0).finish()
    await flush()
    expect(log.filter((line) => line.includes(':start:'))).toEqual(['a:start:first'])
  })

  it('truncates the WAL after a rebuild even below the limit, and not after a small apply (PF12)', async () => {
    const log: string[] = []
    const dispatcher = new IndexDispatcher({ readers: [], writer: recordingWriter(log, () => 50), walFrameLimit: 100 })
    await dispatcher.write({ type: 'apply', vaultId: 'vault_a', root: '/a', changes: [], source: 'queue' })
    await dispatcher.writesIdle()
    expect(dispatcher.stats.checkpoints).toBe(0)
    await dispatcher.write({ type: 'rebuild', vaultId: 'vault_a', root: '/a', head: null })
    await dispatcher.writesIdle()
    expect(log).toEqual(['writer:apply', 'writer:rebuild', 'writer:checkpoint:TRUNCATE'])
    expect(dispatcher.stats.checkpoints).toBe(1)
  })

  it('owns checkpoints: past the WAL limit it holds new reads, drains running ones, truncates, then resumes', async () => {
    const log: string[] = []
    const a = controlledReader('a', log)
    const b = controlledReader('b', log)
    let frames = 50
    const writer = recordingWriter(log, () => frames)
    const dispatcher = new IndexDispatcher({ readers: [a.reader, b.reader], writer, walFrameLimit: 100 })
    const before = dispatcher.read({ client: 'w1', id: 1, op: 'before', args: [], scope: 'vault_a' })
    await dispatcher.write({ type: 'apply', vaultId: 'vault_a', root: '/v', changes: [], source: 'queue' })
    expect(writer.commands.map((command) => command.type)).toEqual(['apply'])
    frames = 500
    await dispatcher.write({ type: 'apply', vaultId: 'vault_a', root: '/v', changes: [], source: 'queue' })
    await flush()
    // The running read is drained first; reads arriving now wait.
    const held = dispatcher.read({ client: 'w1', id: 2, op: 'held', args: [], scope: 'vault_a' })
    await flush()
    expect(log).not.toContain('writer:checkpoint:TRUNCATE')
    expect(log).not.toContain('b:start:held')
    at(a.running, 0).finish()
    await expect(before).resolves.toEqual({ ok: true, value: 'before' })
    await flush()
    await flush()
    const checkpointAt = log.indexOf('writer:checkpoint:TRUNCATE')
    expect(checkpointAt).toBeGreaterThan(log.indexOf('a:end:before'))
    expect(log.findIndex((line) => line.endsWith(':start:held'))).toBeGreaterThan(checkpointAt)
    const runningHeld = [...a.running, ...b.running].find((entry) => entry.op === 'held')
    runningHeld?.finish()
    await expect(held).resolves.toEqual({ ok: true, value: 'held' })
    expect(dispatcher.stats).toMatchObject({ checkpoints: 1, maxWalFrames: 500, heldReadsMax: 1 })
  })

  it('answers a read that outruns its budget as timed out, replaces its stuck reader, and never lets it hold up reads or a checkpoint', async () => {
    const log: string[] = []
    const runaway = controlledReader('runaway', log)
    const terminated: string[] = []
    runaway.reader.terminate = () => { terminated.push('runaway') }
    const fresh = controlledReader('fresh', log)
    let stuckCalls = 0
    const dispatcher = new IndexDispatcher({
      readers: [runaway.reader],
      writer: recordingWriter(log, () => 0),
      walFrameLimit: 100,
      readBudgetMs: 20,
      stuckLimitMs: 40,
      replaceReader: async () => fresh.reader,
      onReaderStuck: () => { stuckCalls += 1 },
    })
    // A runaway (a recursive CTE): it never finishes on its own.
    const stuck = dispatcher.read({ client: 'w1', id: 1, op: 'runaway', args: [], scope: 'vault_a' })
    await expect(stuck).resolves.toMatchObject({ ok: false, reason: 'timeout' })
    expect(terminated).toEqual(['runaway'])
    expect(dispatcher.stats.readsTimedOut).toBe(1)
    // Reads keep flowing on the reader that replaced it.
    const next = dispatcher.read({ client: 'w1', id: 2, op: 'next', args: [], scope: 'vault_a' })
    await flush()
    expect(log).toContain('fresh:start:next')
    at(fresh.running, 0).finish()
    await expect(next).resolves.toEqual({ ok: true, value: 'next' })
    // A checkpoint does not wait for the abandoned read.
    await expect(dispatcher.checkpoint()).resolves.toMatchObject({ busy: false })
    // Still busy well past its budget (a native query terminate can't stop): the service is told.
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(stuckCalls).toBe(1)
    // Its late answer is dropped, and it never serves again.
    at(runaway.running, 0).finish()
    await flush()
    const after = dispatcher.read({ client: 'w1', id: 3, op: 'after', args: [], scope: 'vault_a' })
    await flush()
    expect(log).not.toContain('runaway:start:after')
    at(fresh.running, 1).finish()
    await expect(after).resolves.toEqual({ ok: true, value: 'after' })
  })

  it('runs writes one at a time, in order', async () => {
    const order: string[] = []
    let release: () => void = () => undefined
    const writer: WriterPort = {
      call(command) {
        order.push(`start:${(command as { vaultId?: string }).vaultId}`)
        return new Promise((resolve) => {
          const done = () => { order.push(`end:${(command as { vaultId?: string }).vaultId}`); resolve({ walFrames: 0 }) }
          if ((command as { vaultId?: string }).vaultId === 'first') release = done
          else done()
        })
      },
    }
    const dispatcher = new IndexDispatcher({ readers: [], writer, walFrameLimit: 100 })
    const first = dispatcher.write({ type: 'apply', vaultId: 'first', root: '/a', changes: [], source: 'queue' })
    const second = dispatcher.write({ type: 'apply', vaultId: 'second', root: '/b', changes: [], source: 'queue' })
    await flush()
    expect(order).toEqual(['start:first'])
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['start:first', 'end:first', 'start:second', 'end:second'])
  })
})
