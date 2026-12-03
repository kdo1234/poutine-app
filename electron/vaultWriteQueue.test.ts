import { describe, expect, it } from 'vitest'
import casesFile from '../shared/contracts/vault-write-queue/cases.json' with { type: 'json' }
import queueProtocol from '../shared/contracts/vault-write-queue/protocol.json' with { type: 'json' }
import { contentRevision } from '../src/domain/contentRevision'
import { commitRetryDelayMs, commitRetryFirstDelayMs, commitRetryMaxAttempts, commitRetryMaxDelayMs } from '../src/domain/vaultCommitHealth'
import {
  createVaultWriteQueue,
  createVaultWriteQueueRegistry,
  isQueueFilePath,
  vaultChangeSourceForWindow,
  vaultOpAgentRunId,
  vaultBatchOpsFromIpc,
  vaultWriteAttributionFromIpc,
  vaultTextWriteConditionFromIpc,
  VaultOpPartialError,
  type VaultFileOp,
  type VaultQueueJobInfo,
  type VaultWriteQueue,
  type VaultWriteQueueEffects,
  type VaultWriteQueueScheduler,
} from './vaultWriteQueue'

// The shared vectors (shared/contracts/vault-write-queue/cases.json; format in protocol.json's
// caseFormat) run against the queue with an in-memory tree and git: STORE-9, SYNC-3, RULE-1.

type CaseOp = { type: string; path?: string; content?: string; expectedRevisionOf?: string; createOnly?: boolean; from?: string; to?: string }
type CaseJob = CaseOp & {
  id: string
  ops?: CaseOp[]
  paths?: string[] | 'all'
  writes?: Record<string, string | null>
  files?: Record<string, string>
  blocked?: boolean
  fail?: boolean
  origin?: string
}
type CaseStep = { submit?: CaseJob; release?: string; settle?: boolean }
type ExpectedResult = { ok?: boolean; error?: boolean; revisionOf?: string; reason?: string; currentRevisionOf?: string | null; committed?: boolean }
type QueueCase = {
  name: string
  platforms?: Array<"mac" | "ios">
  files: Record<string, string>
  dirty?: Record<string, string>
  links?: Record<string, string>
  steps: CaseStep[]
  expect: {
    order: string[]
    commits: Array<{ job: string; files: Record<string, string | null> }>
    results?: Record<string, ExpectedResult>
    files: Record<string, string>
    links?: Record<string, string>
    pending?: string[]
    changes?: Array<{ job: string; path: string; event: string }>
    health?: { state: string }
  }
}

const queueCases = (casesFile as unknown as { cases: QueueCase[] }).cases

type ManualTimer = { callback: () => void; cancelled: boolean; fired: boolean }

function manualScheduler(now: () => number = () => 0) {
  const timers: ManualTimer[] = []
  const scheduler: VaultWriteQueueScheduler = {
    setTimer(callback) {
      const timer: ManualTimer = { callback, cancelled: false, fired: false }
      timers.push(timer)
      return timer
    },
    clearTimer(handle) { (handle as ManualTimer).cancelled = true },
    now,
  }
  const live = () => timers.filter((timer) => !timer.cancelled && !timer.fired)
  return {
    scheduler,
    live,
    fire() {
      const due = live()
      for (const timer of due) {
        timer.fired = true
        timer.callback()
      }
      return due.length
    },
  }
}

async function quiesce() {
  for (let turn = 0; turn < 40; turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve) })
}

function memoryVault(files: Record<string, string>, specs: Map<string, CaseJob>, dirty: Record<string, string> = {}, linkTargets: Record<string, string> = {}) {
  let committed = new Map(Object.entries(files))
  // A case's crash residue: on disk, never committed, not pending.
  const tree = new Map([...committed, ...Object.entries(dirty)])
  // Symlinks, as main's apply and readBytes treat them: a delete removes the link, any other op
  // on it throws, and its bytes can't be read for an undo (SEC-1).
  const links = new Map(Object.entries(linkTargets))
  function refuseLink(...paths: string[]) {
    const link = paths.find((path) => links.has(path))
    if (link !== undefined) throw new Error(`${link} is a symbolic link`)
  }
  const order: string[] = []
  const commits: Array<{ job: string; files: Record<string, string | null> }> = []
  const changes: Array<{ job: string; path: string; event: string }> = []
  const gates = new Map<string, () => void>()
  const overlaps: string[] = []
  let active: string | null = null

  async function enter(job: VaultQueueJobInfo) {
    if (active !== null && active !== job.id) overlaps.push(`${job.id} ran during ${active}`)
    active = job.id
    if (specs.get(job.id)?.blocked && !gates.has(`done:${job.id}`)) {
      await new Promise<void>((resolve) => { gates.set(job.id, resolve) })
      gates.set(`done:${job.id}`, () => undefined)
    }
    if (specs.get(job.id)?.fail) {
      active = null
      throw new Error(`${job.id} failed`)
    }
  }

  function commitFiles(job: string, paths: readonly string[] | 'all') {
    const candidates = paths === 'all' ? new Set([...tree.keys(), ...committed.keys()]) : new Set(paths)
    const changed: Record<string, string | null> = {}
    for (const path of candidates) {
      const now = tree.get(path) ?? null
      if (now !== (committed.get(path) ?? null)) changed[path] = now
    }
    if (Object.keys(changed).length === 0) return false
    commits.push({ job, files: changed })
    for (const [path, content] of Object.entries(changed)) {
      if (content === null) committed.delete(path)
      else committed.set(path, content)
    }
    return true
  }

  const effects: VaultWriteQueueEffects = {
    onCommitHealth: () => undefined,
    readText: async (path) => tree.get(path) ?? null,
    readBytes: async (path) => {
      refuseLink(path)
      const text = tree.get(path)
      return text === undefined ? null : new Uint8Array(Buffer.from(text, 'utf8'))
    },
    async apply(op: VaultFileOp, job) {
      await enter(job)
      try {
        if (op.type === 'delete' && links.delete(op.path)) return
        refuseLink(...(op.type === 'move' ? [op.from, op.to] : [op.path]))
        if (op.type === 'write') tree.set(op.path, op.content)
        else if (op.type === 'writeBinary') tree.set(op.path, Buffer.from(op.bytes).toString('utf8'))
        else if (op.type === 'append') tree.set(op.path, (tree.get(op.path) ?? '') + op.content)
        else if (op.type === 'delete') tree.delete(op.path)
        else {
          const content = tree.get(op.from)
          if (content === undefined) throw new Error(`${op.from} does not exist`)
          if (tree.has(op.to)) throw new Error(`${op.to} exists`)
          tree.delete(op.from)
          tree.set(op.to, content)
        }
      } finally {
        // A failed op has finished too: the next job must not look like it overlapped.
        active = null
      }
    },
    async commit(request, job) {
      await enter(job)
      const committedNow = commitFiles(job.id, request.paths)
      active = null
      return { committed: committedNow }
    },
    emitChange(change) { changes.push({ job: change.job.id, path: change.path, event: change.event }) },
    onJobStart(job) { order.push(job.id) },
  }

  async function exclusiveWork(job: VaultQueueJobInfo, spec: CaseJob) {
    await enter(job)
    if (spec.type === 'sync') {
      for (const [path, content] of Object.entries(spec.writes ?? {})) {
        if (content === null) tree.delete(path)
        else tree.set(path, content)
      }
      commitFiles(job.id, Object.keys(spec.writes ?? {}))
    } else {
      tree.clear()
      for (const [path, content] of Object.entries(spec.files ?? {})) tree.set(path, content)
      committed = new Map(tree)
    }
    active = null
    return { ok: true }
  }

  return {
    tree,
    links,
    effects,
    order,
    commits,
    changes,
    overlaps,
    exclusiveWork,
    release(id: string) {
      const release = gates.get(id)
      if (!release) throw new Error(`${id} is not waiting to be released`)
      gates.delete(id)
      release()
    },
  }
}

function caseOp(op: CaseOp): VaultFileOp {
  switch (op.type) {
  case 'write':
    return {
      type: 'write',
      path: op.path!,
      content: op.content!,
      ...(op.expectedRevisionOf !== undefined ? { expectedRevision: contentRevision(op.expectedRevisionOf) } : {}),
      ...(op.createOnly ? { createOnly: true } : {}),
    }
  case 'writeBinary':
    return { type: 'writeBinary', path: op.path!, bytes: new Uint8Array(Buffer.from(op.content!, 'utf8')) }
  case 'append':
    return { type: 'append', path: op.path!, content: op.content! }
  case 'delete':
    return { type: 'delete', path: op.path!, ...(op.expectedRevisionOf !== undefined ? { expectedRevision: contentRevision(op.expectedRevisionOf) } : {}) }
  case 'move':
    return { type: 'move', from: op.from!, to: op.to! }
  default:
    throw new Error(`unknown op ${op.type}`)
  }
}

function submit(queue: VaultWriteQueue, vault: ReturnType<typeof memoryVault>, job: CaseJob): Promise<unknown> {
  const origin = job.origin ?? null
  switch (job.type) {
  case 'write': {
    const op = caseOp(job) as Extract<VaultFileOp, { type: 'write' }>
    return queue.write({ path: op.path, content: op.content, ...(op.expectedRevision !== undefined ? { expectedRevision: op.expectedRevision } : {}), ...(op.createOnly ? { createOnly: true } : {}) }, origin, job.id)
  }
  case 'writeBinary':
    return queue.writeBinary(job.path!, new Uint8Array(Buffer.from(job.content!, 'utf8')), origin, job.id)
  case 'append':
    return queue.append(job.path!, job.content!, origin, job.id)
  case 'delete':
    return queue.delete(job.path!, origin, job.id)
  case 'move':
    return queue.move(job.from!, job.to!, origin, job.id)
  case 'batch':
    return queue.batch((job.ops ?? []).map(caseOp), origin, job.id)
  case 'commit':
    return queue.commit(job.paths ?? 'all', undefined, job.id)
  case 'snapshot':
    return queue.snapshot(job.id)
  case 'drain':
    return queue.drain(job.id)
  case 'restore':
  case 'sync':
    return queue.exclusive(job.type, (info) => vault.exclusiveWork(info, job), job.id)
  default:
    throw new Error(`unknown job type ${job.type}`)
  }
}

function expectResult(id: string, actual: unknown, expected: ExpectedResult) {
  if (expected.error) {
    expect(actual, id).toEqual({ error: true })
    return
  }
  const result = actual as { ok: boolean; revision?: string; reason?: string; currentRevision?: string | null; committed?: boolean }
  expect(result.ok, id).toBe(expected.ok)
  if (expected.revisionOf !== undefined) expect(result.revision, id).toBe(contentRevision(expected.revisionOf))
  if (expected.reason !== undefined) expect(result.reason, id).toBe(expected.reason)
  if (expected.currentRevisionOf !== undefined) {
    expect(result.currentRevision, id).toBe(expected.currentRevisionOf === null ? null : contentRevision(expected.currentRevisionOf))
  }
  if (expected.committed !== undefined) expect(result.committed, id).toBe(expected.committed)
}

async function runCase(queueCase: QueueCase) {
  const specs = new Map<string, CaseJob>()
  for (const step of queueCase.steps) {
    if (step.submit) specs.set(step.submit.id, step.submit)
  }
  const vault = memoryVault(queueCase.files, specs, queueCase.dirty, queueCase.links)
  const timers = manualScheduler()
  const queue = createVaultWriteQueue(vault.effects, { scheduler: timers.scheduler })
  const results = new Map<string, unknown>()
  const settled: Array<Promise<void>> = []

  async function settle() {
    for (let round = 0; round < 20; round += 1) {
      await quiesce()
      if (timers.fire() === 0) break
    }
    await quiesce()
  }

  for (const step of queueCase.steps) {
    if (!step.submit) await quiesce()
    if (step.submit) {
      const id = step.submit.id
      settled.push(submit(queue, vault, step.submit).then(
        (value) => { results.set(id, value) },
        () => { results.set(id, { error: true }) },
      ))
    } else if (step.release) {
      vault.release(step.release)
    } else if (step.settle) {
      await settle()
    }
  }
  await settle()
  await Promise.all(settled)

  expect(vault.overlaps).toEqual([])
  expect(vault.order).toEqual(queueCase.expect.order)
  expect(vault.commits).toEqual(queueCase.expect.commits)
  for (const [id, expected] of Object.entries(queueCase.expect.results ?? {})) expectResult(id, results.get(id), expected)
  expect(Object.fromEntries(vault.tree)).toEqual(queueCase.expect.files)
  expect(Object.fromEntries(vault.links)).toEqual(queueCase.expect.links ?? {})
  expect(queue.pendingPaths()).toEqual(queueCase.expect.pending ?? [])
  if (queueCase.expect.changes) expect(vault.changes).toEqual(queueCase.expect.changes)
  if (queueCase.expect.health) expect(queue.commitHealth().state).toBe(queueCase.expect.health.state)
}

describe('vault write queue shared vectors (STORE-9, SYNC-3, RULE-1)', () => {
  it('has vectors', () => {
    expect(queueCases.length).toBeGreaterThan(10)
  })
  // A case may name the platforms it applies to (protocol.json caseFormat.platforms); this runner is the Mac's.
  for (const queueCase of queueCases.filter((candidate) => !candidate.platforms || candidate.platforms.includes('mac'))) {
    it(queueCase.name, async () => {
      await runCase(queueCase)
    })
  }
})

describe('vault write queue commit retry (SD3, R8)', () => {
  it('uses the retry bounds the shared protocol names (the iOS queue reads them too)', () => {
    expect({ firstDelayMs: commitRetryFirstDelayMs, maxDelayMs: commitRetryMaxDelayMs, maxAttempts: commitRetryMaxAttempts }).toEqual(queueProtocol.commitRetry)
  })
})

describe('vault write queue', () => {
  function plainVault(files: Record<string, string> = {}) {
    return memoryVault(files, new Map())
  }

  it('submits the auto commit while busy once the oldest pending path waited the max delay (R4)', async () => {
    let now = 0
    const timers = manualScheduler(() => now)
    const vault = plainVault()
    const queue = createVaultWriteQueue(vault.effects, { scheduler: timers.scheduler, autoCommitMaxDelayMs: 1000 })
    await queue.write({ path: 'note/a.md', content: '1' })
    // Busy from here on: every write is queued before the previous one finishes.
    now = 500
    const second = queue.write({ path: 'note/b.md', content: '2' })
    const third = queue.write({ path: 'note/c.md', content: '3' })
    now = 1500
    await Promise.all([second, third, queue.write({ path: 'note/d.md', content: '4' })])
    await quiesce()
    // No idle timer fired: the overdue path made the queue submit the commit behind the queued write.
    expect(vault.order).toEqual(['write#1', 'write#2', 'write#3', 'write#4', 'auto#1'])
    expect(vault.commits).toEqual([{ job: 'auto#1', files: { 'note/a.md': '1', 'note/b.md': '2', 'note/c.md': '3', 'note/d.md': '4' } }])
  })

  it('never commits a root that does not auto-commit (a standalone file folder)', async () => {
    const timers = manualScheduler()
    const vault = plainVault()
    const queue = createVaultWriteQueue(vault.effects, { scheduler: timers.scheduler, autoCommit: false })
    await queue.write({ path: 'eval.toml', content: 'x' })
    await queue.run('eval-import', async ({ wrote }) => { wrote('eval.toml') })
    await quiesce()
    expect(timers.fire()).toBe(0)
    expect(await queue.drain()).toEqual({ ok: true, committed: false })
    expect(vault.commits).toEqual([])
  })

  it('a snapshot takes every pending path and puts back paths the commit kept (STORE-9, SY4)', async () => {
    const vault = plainVault()
    const queue = createVaultWriteQueue({
      ...vault.effects,
      async commit(request, job) {
        if (request.kind !== 'snapshot') return vault.effects.commit(request, job)
        const committed = await vault.effects.commit({ ...request, paths: ['note/a.md'] }, job)
        return { committed: committed.committed, keepPending: ['note/held.md'] }
      },
    }, { scheduler: manualScheduler().scheduler })
    await queue.write({ path: 'note/a.md', content: 'a' })
    await queue.write({ path: 'note/held.md', content: 'held' })
    await queue.append('chat/events.jsonl', 'x\n')
    await queue.snapshot()
    expect(queue.pendingPaths()).toEqual(['note/held.md'])
    expect(vault.commits).toEqual([{ job: 'snapshot#4', files: { 'note/a.md': 'a' } }])
  })

  it('keeps the app runtime files out of the pending set but still tells the windows', async () => {
    const vault = plainVault()
    const queue = createVaultWriteQueue({ ...vault.effects, committable: (path) => !path.startsWith('.poutine/') }, { scheduler: manualScheduler().scheduler })
    await queue.append('.poutine/logs/today.log', 'line\n')
    expect(queue.pendingPaths()).toEqual([])
    expect(vault.changes).toEqual([{ job: 'append#1', path: '.poutine/logs/today.log', event: 'change' }])
  })

  // SD3 (x14-commit-failure, inverted): a failed commit keeps its paths pending, is exposed as
  // commit health, and is retried with a bounded backoff until it commits or gives up.
  it('reports a failed auto commit as commit health and retries it with backoff (R8, SD3)', async () => {
    const timers = manualScheduler()
    const vault = plainVault()
    const reports: string[] = []
    let failing = true
    let attempts = 0
    const queue = createVaultWriteQueue({
      ...vault.effects,
      commit: async (request, job) => {
        attempts += 1
        if (failing) throw new Error("fatal: Unable to create '/v/.git/index.lock': File exists.\n\nAnother git process seems to be running.")
        return vault.effects.commit(request, job)
      },
      onCommitHealth: (health, failure) => reports.push(`${failure?.job.id ?? '-'} ${JSON.stringify(health)}`),
    }, { scheduler: timers.scheduler })
    await expect(queue.write({ path: 'note/a.md', content: '1' })).resolves.toMatchObject({ ok: true })
    await quiesce()
    timers.fire() // the idle timer: auto#1 fails
    await quiesce()
    expect(attempts).toBe(1)
    expect(queue.pendingPaths()).toEqual(['note/a.md'])
    const reason = 'another git program is using this vault (.git/index.lock)'
    expect(queue.commitHealth()).toEqual({ state: 'retrying', attempt: 1, nextAt: 2000, reason })
    expect(timers.live()).toHaveLength(1) // the retry is scheduled
    timers.fire()
    await quiesce()
    expect(attempts).toBe(2)
    expect(queue.commitHealth()).toEqual({ state: 'retrying', attempt: 2, nextAt: 4000, reason })
    failing = false
    timers.fire()
    await quiesce()
    expect(queue.commitHealth()).toEqual({ state: 'ok' })
    expect(queue.pendingPaths()).toEqual([])
    expect(timers.live()).toEqual([])
    expect(reports).toEqual([
      `auto#1 ${JSON.stringify({ state: 'retrying', attempt: 1, nextAt: 2000, reason })}`,
      `auto#2 ${JSON.stringify({ state: 'retrying', attempt: 2, nextAt: 4000, reason })}`,
      `- ${JSON.stringify({ state: 'ok' })}`,
    ])
  })

  it('gives up as failed after the bounded retries, and the user Retry commits with a fresh backoff (SD3)', async () => {
    const timers = manualScheduler()
    const vault = plainVault()
    let failing = true
    const queue = createVaultWriteQueue({
      ...vault.effects,
      commit: async (request, job) => {
        if (failing) throw new Error('error: disk full')
        return vault.effects.commit(request, job)
      },
    }, { scheduler: timers.scheduler })
    await queue.write({ path: 'note/a.md', content: '1' })
    await quiesce()
    for (let round = 0; round <= commitRetryMaxAttempts; round += 1) {
      timers.fire()
      await quiesce()
    }
    expect(queue.commitHealth()).toEqual({ state: 'failed', reason: 'disk full' })
    expect(timers.live()).toEqual([])
    expect(queue.pendingPaths()).toEqual(['note/a.md'])
    failing = false
    await expect(queue.retryCommits()).resolves.toEqual({ state: 'ok' })
    expect(queue.pendingPaths()).toEqual([])
  })

  it.each([[1, 2000], [2, 4000], [5, 32000], [6, 60000], [8, 60000]])('waits %i retries out with a %i ms backoff, capped', (attempt, delay) => {
    expect(commitRetryDelayMs(attempt)).toBe(delay)
  })

  it('retries a deferred snapshot as a snapshot, with nothing pending to carry its outside edits (R10)', async () => {
    const timers = manualScheduler()
    const vault = plainVault()
    let lockHeld = true
    const asked: string[] = []
    const queue = createVaultWriteQueue({
      ...vault.effects,
      commit: (request, job) => {
        asked.push(request.kind)
        return lockHeld ? Promise.resolve({ committed: false, deferred: true }) : vault.effects.commit(request, job)
      },
    }, { scheduler: timers.scheduler })
    // The vault-open snapshot meets the lock: another app's edits are on disk and nothing is pending.
    await queue.snapshot()
    await quiesce()
    lockHeld = false
    expect(timers.fire()).toBe(1)
    await quiesce()
    expect(asked).toEqual(['snapshot', 'snapshot'])
    expect(timers.live()).toHaveLength(0)
  })

  it('defers an auto commit while a sync holds the repo lock, keeps its paths pending and retries later (R10)', async () => {
    const timers = manualScheduler()
    const vault = plainVault()
    let lockHeld = true
    const queue = createVaultWriteQueue({
      ...vault.effects,
      commit: (request, job) => lockHeld ? Promise.resolve({ committed: false, deferred: true }) : vault.effects.commit(request, job),
    }, { scheduler: timers.scheduler })
    await queue.write({ path: 'note/a.md', content: '1' })
    await quiesce()
    expect(timers.fire()).toBe(1) // the idle timer: auto#1 is deferred
    await quiesce()
    expect(queue.pendingPaths()).toEqual(['note/a.md'])
    // A write during the sync runs at once and does not re-arm the commit before the retry.
    await queue.write({ path: 'note/b.md', content: '2' })
    await quiesce()
    expect(timers.live()).toHaveLength(1)
    lockHeld = false
    expect(timers.fire()).toBe(1) // the retry re-arms the idle timer
    await quiesce()
    expect(timers.fire()).toBe(1)
    await quiesce()
    expect(vault.order).toEqual(['write#1', 'auto#1', 'write#2', 'auto#2'])
    expect(vault.commits).toEqual([{ job: 'auto#2', files: { 'note/a.md': '1', 'note/b.md': '2' } }])
    expect(queue.pendingPaths()).toEqual([])
  })

  it('lets a main-side bulk writer report the paths it wrote itself: they join the pending set and go to every window (run, R3)', async () => {
    const timers = manualScheduler()
    const vault = plainVault()
    const queue = createVaultWriteQueue(vault.effects, { scheduler: timers.scheduler })
    const result = await queue.run('browser-clip', async ({ wrote }) => {
      vault.tree.set('source/s.toml', 's')
      wrote('source/s.toml')
      wrote('source/old.toml', 'unlink')
      return 'clipped'
    })
    expect(result).toBe('clipped')
    expect(queue.pendingPaths()).toEqual(['source/old.toml', 'source/s.toml'])
    expect(vault.changes).toEqual([
      { job: 'browser-clip#1', path: 'source/s.toml', event: 'change' },
      { job: 'browser-clip#1', path: 'source/old.toml', event: 'unlink' },
    ])
    await quiesce()
    timers.fire()
    await quiesce()
    expect(vault.commits).toEqual([{ job: 'auto#1', files: { 'source/s.toml': 's' } }])
  })

  it('a run id survives the queue and a refused-then-retried write; a user write and a refused write carry none (FR87)', async () => {
    const vault = plainVault({ 'note/a.md': 'old' })
    const seen: Array<{ path: string; runId: string | undefined }> = []
    const effects: VaultWriteQueueEffects = { ...vault.effects, emitChange: (change) => { seen.push({ path: change.path, runId: vaultOpAgentRunId(change.op) }) } }
    const queue = createVaultWriteQueue(effects, { scheduler: manualScheduler().scheduler })
    const refused = await queue.write({ path: 'note/a.md', content: 'agent', expectedRevision: 'stale', agentRunId: 'run-1' })
    expect(refused).toMatchObject({ ok: false, reason: 'changed' })
    expect(seen).toEqual([])
    await queue.write({ path: 'note/a.md', content: 'agent', expectedRevision: contentRevision('old'), agentRunId: 'run-1' })
    await queue.write({ path: 'note/b.md', content: 'user' })
    await queue.writeBinary('note/c.bin', new Uint8Array([1]), null, undefined, { agentRunId: 'run-1' })
    await queue.batch(vaultBatchOpsFromIpc([{ type: 'write', path: 'note/d.md', content: 'x', agentRunId: 'run-2' }, { type: 'delete', path: 'note/b.md' }]))
    expect(seen).toEqual([
      { path: 'note/a.md', runId: 'run-1' },
      { path: 'note/b.md', runId: undefined },
      { path: 'note/c.bin', runId: 'run-1' },
      { path: 'note/d.md', runId: 'run-2' },
      { path: 'note/b.md', runId: undefined },
    ])
  })

  it("writes a main-side job's text through the queue's own apply, never around it (history restore, SEC-1)", async () => {
    const vault = plainVault({ 'note/a.md': 'old' })
    const applied: VaultFileOp[] = []
    const effects: VaultWriteQueueEffects = { ...vault.effects, apply: async (op, job) => { applied.push(op); await vault.effects.apply(op, job) } }
    const queue = createVaultWriteQueue(effects, { scheduler: manualScheduler().scheduler })
    await queue.run('history-restore', ({ writeText }) => writeText('note/a.md', 'restored', 'restore'))
    expect(applied).toEqual([{ type: 'write', path: 'note/a.md', content: 'restored' }])
    expect(vault.changes).toEqual([{ job: 'history-restore#1', path: 'note/a.md', event: 'change' }])
    expect(queue.pendingPaths()).toEqual(['note/a.md'])
    await expect(queue.run('history-restore', ({ writeText }) => writeText('../escape.md', 'x'))).rejects.toThrow(/no file below the vault/u)
    expect(applied).toHaveLength(1)
    // A binary file's history restore writes its exact bytes the same way.
    const bytes = new Uint8Array([0x89, 0x50, 0x00, 0xff])
    await queue.run('history-restore', ({ writeBinary }) => writeBinary('attachment/p.png', bytes, 'restore'))
    expect(applied[1]).toEqual({ type: 'writeBinary', path: 'attachment/p.png', bytes })
    expect(vault.changes.at(-1)).toEqual({ job: 'history-restore#3', path: 'attachment/p.png', event: 'change' })
    await expect(queue.run('history-restore', ({ writeBinary }) => writeBinary('../escape.png', bytes))).rejects.toThrow(/no file below the vault/u)
    expect(applied).toHaveLength(2)
    // A delete (a removed source page's files) is a `delete` op of the job, reported as an unlink.
    await queue.run('source-pages', ({ deleteFile }) => deleteFile('note/a.md'))
    expect(applied[2]).toEqual({ type: 'delete', path: 'note/a.md' })
    expect(vault.changes.at(-1)).toEqual({ job: 'source-pages#5', path: 'note/a.md', event: 'unlink' })
    await expect(queue.run('source-pages', ({ deleteFile }) => deleteFile('../escape.md'))).rejects.toThrow(/no file below the vault/u)
    expect(applied).toHaveLength(3)
  })

  it('fails a file op that names no file below the vault before it touches the disk (SEC-1)', async () => {
    const vault = plainVault({ 'note/a.md': 'a' })
    const queue = createVaultWriteQueue(vault.effects, { scheduler: manualScheduler().scheduler })
    for (const path of ['', '.', 'note/..', '../other/a.md', '/abs/a.md', 'C:/a.md', 'note\\a.md', 'a//b.md', '.git/config', 'sub/.GIT/HEAD']) {
      await expect(queue.delete(path), path).rejects.toThrow(/no file below the vault/u)
    }
    await expect(queue.move('note/a.md', '')).rejects.toThrow(/no file below the vault/u)
    await expect(queue.batch([{ type: 'write', path: 'note/b.md', content: 'b' }, { type: 'delete', path: '..' }])).rejects.toThrow(/no file below the vault/u)
    // Nothing was applied, not even the batch's good op.
    expect(vault.changes).toEqual([])
    expect(queue.pendingPaths()).toEqual([])
    await queue.delete('note/a.md')
    expect(vault.changes).toEqual([expect.objectContaining({ path: 'note/a.md', event: 'unlink' })])
  })

  it('deletes a file with an expected revision only while it still has it, before any op of the batch (READ-3)', async () => {
    const vault = plainVault({ 'assets/s/old.md': 'old', 'assets/s/edited.md': 'edited later' })
    const queue = createVaultWriteQueue(vault.effects, { scheduler: manualScheduler().scheduler })
    const refused = await queue.batch([
      { type: 'write', path: 'assets/s/new.md', content: 'new' },
      { type: 'delete', path: 'assets/s/edited.md', expectedRevision: contentRevision('as clipped') },
    ])
    expect(refused).toMatchObject({ ok: false, reason: 'changed', failedOp: 1 })
    expect(vault.changes).toEqual([])
    await expect(queue.batch([{ type: 'delete', path: 'assets/s/old.md', expectedRevision: contentRevision('old') }])).resolves.toMatchObject({ ok: true })
    expect(vault.changes).toEqual([expect.objectContaining({ path: 'assets/s/old.md', event: 'unlink' })])
  })

  it('keeps, reports and names a path a failed batch cannot undo, and undoes the rest (R11)', async () => {
    const vault = plainVault({ 'assets/old.png': 'OLD' })
    const unreadable = new Set(['assets/old.png'])
    const queue = createVaultWriteQueue({
      ...vault.effects,
      readBytes: async (path) => {
        if (unreadable.has(path) && vault.tree.has(path)) throw new Error(`EISDIR: ${path}`)
        return vault.effects.readBytes(path)
      },
    }, { scheduler: manualScheduler().scheduler })
    await expect(queue.batch([
      { type: 'write', path: 'note/new.md', content: 'n' },
      { type: 'delete', path: 'assets/old.png' },
      { type: 'move', from: 'note/missing.md', to: 'note/e.md' },
    ])).rejects.toThrow(/note\/missing\.md does not exist\. The job's writes to assets\/old\.png could not be undone/u)
    expect(Object.fromEntries(vault.tree)).toEqual({})
    // F3: every path the job touched, once, as it is on disk now.
    expect(vault.changes).toEqual([
      { job: expect.any(String), path: 'note/new.md', event: 'unlink' },
      { job: expect.any(String), path: 'assets/old.png', event: 'unlink' },
    ])
    expect(queue.pendingPaths()).toEqual(['assets/old.png', 'note/new.md'])
  })

  it.each([
    ['a batch', true],
    ['a single move', false],
  ])("keeps, tells and names what %s's failed move had already changed (R11)", async (_label, batched) => {
    const vault = plainVault({ 'note/a.md': 'a' })
    const queue = createVaultWriteQueue({
      ...vault.effects,
      async apply(op, job) {
        if (op.type !== 'move') return vault.effects.apply(op, job)
        // Linked the target, then could not unlink the source: both paths name the file.
        vault.tree.set(op.to, vault.tree.get(op.from)!)
        throw new VaultOpPartialError([op.from, op.to], new Error('EACCES: unlink note/a.md'))
      },
    }, { scheduler: manualScheduler().scheduler })
    const job = batched
      ? queue.batch([{ type: 'write', path: 'note/new.md', content: 'n' }, { type: 'move', from: 'note/a.md', to: 'note/b.md' }])
      : queue.move('note/a.md', 'note/b.md')
    await expect(job).rejects.toThrow(/EACCES: unlink note\/a\.md\. The job's writes to note\/a\.md, note\/b\.md could not be undone/u)
    expect(Object.fromEntries(vault.tree)).toEqual({ 'note/a.md': 'a', 'note/b.md': 'a' })
    expect(vault.changes.map((change) => `${change.path} ${change.event}`)).toEqual([...batched ? ['note/new.md unlink'] : [], 'note/a.md change', 'note/b.md change'])
    expect(queue.pendingPaths()).toEqual(['note/a.md', 'note/b.md', ...batched ? ['note/new.md'] : []])
  })

  it('gives every window of a vault one queue, whatever the root spelling (R1)', () => {
    const registry = createVaultWriteQueueRegistry(() => createVaultWriteQueue(plainVault().effects))
    expect(registry.for('/vaults/a/')).toBe(registry.for('/vaults/a'))
    expect(registry.for('/vaults/a')).not.toBe(registry.for('/vaults/b'))
    expect(registry.roots()).toEqual(['/vaults/a', '/vaults/b'])
  })

  it('gives a Windows vault one queue for both separator spellings (PORT-1)', () => {
    const registry = createVaultWriteQueueRegistry(() => createVaultWriteQueue(plainVault().effects))
    const queue = registry.for('C:\\Vaults\\a')
    expect(registry.for('C:/Vaults/a')).toBe(queue)
    expect(registry.existing('c:/Vaults/a/')).toBe(queue)
    expect(registry.roots()).toEqual(['C:\\Vaults\\a'])
  })

  it('accepts only a revision or create-only as the condition of a renderer text write (SEC-1)', () => {
    expect(vaultTextWriteConditionFromIpc({ expectedRevision: 'r1' })).toEqual({ expectedRevision: 'r1' })
    expect(vaultTextWriteConditionFromIpc({ createOnly: true, expectedRevision: 'r1' })).toEqual({ createOnly: true })
    expect(vaultTextWriteConditionFromIpc({ expectedRevision: 7, createOnly: 'yes' })).toEqual({})
    expect(vaultTextWriteConditionFromIpc(null)).toEqual({})
    expect(vaultTextWriteConditionFromIpc('r1')).toEqual({})
  })

  it("shows a window's own write as local and every other window's as a change to re-read (STORE-2)", () => {
    expect(vaultChangeSourceForWindow('local-ui', 7, 7)).toBe('local-ui')
    expect(vaultChangeSourceForWindow('local-ui', 7, 8)).toBe('external')
    expect(vaultChangeSourceForWindow('local-ui', null, 8)).toBe('local-ui')
    expect(vaultChangeSourceForWindow('restore', 7, 8)).toBe('restore')
  })

  it('puts the new text revision only on a write change, not a delete or a move (STORE-9)', async () => {
    const seen: Array<{ path: string; event: string; revision?: string; hasRevision: boolean }> = []
    const vault = plainVault()
    const queue = createVaultWriteQueue({
      ...vault.effects,
      emitChange(change) {
        seen.push({
          path: change.path,
          event: change.event,
          revision: change.revision,
          hasRevision: Object.hasOwn(change, 'revision'),
        })
      },
    }, { scheduler: manualScheduler().scheduler, autoCommit: false })
    await queue.write({ path: 'note/a.md', content: 'hello' })
    await queue.delete('note/a.md')
    await queue.write({ path: 'note/b.md', content: 'b' })
    await queue.move('note/b.md', 'note/c.md')
    expect(seen).toEqual([
      { path: 'note/a.md', event: 'change', revision: contentRevision('hello'), hasRevision: true },
      { path: 'note/a.md', event: 'unlink', revision: undefined, hasRevision: false },
      { path: 'note/b.md', event: 'change', revision: contentRevision('b'), hasRevision: true },
      { path: 'note/b.md', event: 'unlink', revision: undefined, hasRevision: false },
      { path: 'note/c.md', event: 'change', revision: undefined, hasRevision: false },
    ])
  })

  it('reads the file for a precondition only when the op names one (READ-3)', async () => {
    const applied: string[] = []
    const queue = createVaultWriteQueue({
      onCommitHealth: () => undefined,
      readText: async () => { throw new Error('readText should not run') },
      readBytes: async () => null,
      apply: async (op) => { applied.push(op.type) },
      commit: async () => ({ committed: false }),
    }, { scheduler: manualScheduler().scheduler, autoCommit: false })
    await queue.write({ path: 'note/a.md', content: 'hi' })
    await queue.delete('note/gone.md')
    await queue.batch([{ type: 'delete', path: 'note/extra.md', createOnly: true } as VaultFileOp])
    await queue.move('note/a.md', 'note/b.md')
    await queue.batch([{ type: 'move', from: 'note/b.md', to: 'note/c.md', expectedRevision: 'x' } as VaultFileOp])
    expect(applied).toEqual(['write', 'delete', 'delete', 'move', 'move'])
  })

  it('a restore drops pending paths a failed auto commit put back; a sync keeps them (R7, R8)', async () => {
    const timers = manualScheduler()
    const vault = plainVault()
    const queue = createVaultWriteQueue({
      ...vault.effects,
      commit: async () => { throw new Error('commit failed') },
    }, { scheduler: timers.scheduler })
    await queue.write({ path: 'note/a.md', content: '1' })
    expect(queue.pendingPaths()).toEqual(['note/a.md'])
    await queue.exclusive('sync', async () => 'held')
    expect(queue.pendingPaths()).toEqual(['note/a.md'])
    await queue.exclusive('restore', async () => 'restored')
    expect(queue.pendingPaths()).toEqual([])
  })

  it('refusing writes cancels the idle commit and makes a close drain commit nothing (IN10)', async () => {
    const timers = manualScheduler()
    const vault = plainVault()
    const queue = createVaultWriteQueue(vault.effects, { scheduler: timers.scheduler })
    await queue.write({ path: 'note/a.md', content: '1' })
    expect(timers.live()).toHaveLength(1)
    queue.refuseWrites(null)
    expect(timers.live()).toHaveLength(1)
    queue.refuseWrites('opened by another version')
    expect(timers.live()).toHaveLength(0)
    await expect(queue.drain()).resolves.toEqual({ ok: true, committed: false })
    expect(vault.commits).toEqual([])
    expect(queue.pendingPaths()).toEqual(['note/a.md'])
  })
})

describe('the queue\'s input checks', () => {
  it.each<[unknown, boolean]>([
    ['notes/a.md', true],
    ['a', true],
    ['.gitignore', true],
    ['a..b/c.md', true],
    ['c:d.md', false],
    ['C:/a.md', false],
    ['d/C:/a.md', true],
    ['', false],
    [undefined, false],
    [7, false],
    ['/abs.md', false],
    ['a\\b.md', false],
    ['a//b.md', false],
    ['a/', false],
    ['./a.md', false],
    ['a/../b.md', false],
    ['.git/config', false],
    ['a/.GIT/config', false],
  ])('isQueueFilePath(%j) is %s', (path, valid) => {
    expect(isQueueFilePath(path)).toBe(valid)
  })

  it('takes a run id only when it is a non-empty string of at most 200 characters', () => {
    expect(vaultWriteAttributionFromIpc({ agentRunId: 'run-1' })).toEqual({ agentRunId: 'run-1' })
    expect(vaultWriteAttributionFromIpc({ agentRunId: 'r'.repeat(200) })).toEqual({ agentRunId: 'r'.repeat(200) })
    for (const value of [{ agentRunId: 'r'.repeat(201) }, { agentRunId: '' }, { agentRunId: 7 }, {}, null, undefined, 'run-1']) {
      expect(vaultWriteAttributionFromIpc(value)).toEqual({})
    }
  })

  it('vaultBatchOpsFromIpc takes the three shapes and refuses anything else, an empty list included', () => {
    expect(vaultBatchOpsFromIpc([
      { type: 'write', path: 'a.md', content: 'x', createOnly: true },
      { type: 'write', path: 'b.md', content: 'y', agentRunId: 'run-2' },
      { type: 'move', from: 'a', to: 'b', agentRunId: 'run-1' },
      { type: 'delete', path: 'c.md' },
    ])).toEqual([
      { type: 'write', path: 'a.md', content: 'x', createOnly: true },
      { type: 'write', path: 'b.md', content: 'y', agentRunId: 'run-2' },
      { type: 'move', from: 'a', to: 'b', agentRunId: 'run-1' },
      { type: 'delete', path: 'c.md' },
    ])
    // A delete that also carries move fields is still a delete. A move needs both names to be strings.
    expect(vaultBatchOpsFromIpc([{ type: 'delete', path: 'c.md', from: 'a', to: 'b' }])).toEqual([
      { type: 'delete', path: 'c.md' },
    ])
    expect(() => vaultBatchOpsFromIpc([{ type: 'move', from: 1, to: 'b' }])).toThrow()
    expect(() => vaultBatchOpsFromIpc([{ type: 'move', from: 'a', to: 2 }])).toThrow()
    for (const value of [[], null, 'x', [null], [{ type: 'writeBinary', path: 'a', content: 'x' }], [{ type: 'write', path: 'a' }], [{ type: 'move', from: 'a' }], [{ type: 'delete' }], [{ type: 'append', path: 'a', content: 'x' }]]) {
      expect(() => vaultBatchOpsFromIpc(value)).toThrow()
    }
  })

  it('reads the run id off an op that has one', () => {
    expect(vaultOpAgentRunId({ type: 'write', path: 'a.md', content: 'x', agentRunId: 'run-1' })).toBe('run-1')
    expect(vaultOpAgentRunId({ type: 'move', from: 'a', to: 'b' })).toBeUndefined()
    expect(vaultOpAgentRunId(undefined)).toBeUndefined()
  })

  it('a partial op error names its paths and keeps its cause', () => {
    const cause = new Error('unlink failed')
    const error = new VaultOpPartialError(['a.md', 'b.md'], cause)
    expect(error).toMatchObject({ name: 'VaultOpPartialError', message: 'unlink failed', paths: ['a.md', 'b.md'] })
    expect(error.cause).toBe(cause)
    expect(new VaultOpPartialError([], 'plain').message).toBe('plain')
  })
})
