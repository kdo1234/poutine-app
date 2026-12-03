import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { serializeWorkspaceObject } from '../src/domain/objectYaml'
import { taskRecordFixture } from '../src/test/recordFixtures'
import { runGit } from './commandRunner'
import { createIndexServiceHost } from './indexServiceHost'
import { inProcessUtilityProcess, makeVault, removeFolder, stopInProcessIndexServices, tempFolder, windowPort, writeVaultObject } from './testFixtures/indexServiceFixtures'
import { vaultChangesSince, vaultCommitChanges } from './vaultGitCatchUp'
import { vaultKeyForRoot } from './vaultIdentityOnDisk'
import { createVaultWriteQueue, type VaultWriteQueue } from './vaultWriteQueue'
import { indexReadMessage } from '../src/services/readModel/client/indexWireProtocol'

// STORE-11: snapshots are where changes made outside Poutine enter. Main's `vault:watch`
// submits the vault-open snapshot as a job of the vault's write queue and then opens the vault
// in the index service, whose catch-up is a later job of the same FIFO queue: the snapshot
// commits the outside edit, and the catch-up's git diff from the index's recorded commit
// holds it. A later snapshot (focus, the 5-minute timer) commits an edit made while the vault
// is open, and the host reads that commit's diff from the recorded commit before it records
// the commit. This runs those sequences on a real repository, the real queue, the real host
// and an in-process index service (src/tests/vaultChangeTriggerGuard.test.ts pins main's order).

const folders: string[] = []
function folder(prefix: string) {
  const path = tempFolder(prefix)
  folders.push(path)
  return path
}

afterEach(async () => {
  await stopInProcessIndexServices()
  for (const path of folders.splice(0)) removeFolder(path)
})

async function git(root: string, ...args: string[]) {
  const result = await runGit(root, args)
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

const identity = ['-c', 'user.name=Poutine Test', '-c', 'user.email=test@poutine.local']

/** One app launch: the vault's write queue (snapshot commits = `git add -A` + commit) and main's index service host. */
function launch(root: string, userData: string, options: { failCommitDiffs?: number } = {}) {
  const utility = inProcessUtilityProcess()
  const catchUps: Array<string | null> = []
  const commitDiffs: Array<{ from: string; head: string }> = []
  let failCommitDiffs = options.failCommitDiffs ?? 0
  const host = createIndexServiceHost({
    fork: () => utility,
    start: () => ({ type: 'start', folder: userData }),
    vaultIdForRoot: vaultKeyForRoot,
    // As main wires it: the vault-open catch-up is a job of the vault's write queue.
    changesSince: (vaultRoot, since) => {
      catchUps.push(since)
      return queue.run('index-service-catch-up', () => vaultChangesSince(runGit, vaultRoot, since, { paths: queue.pendingPaths() }))
    },
    // As main wires it: a commit's diff is a job of the vault's write queue too.
    commitChanges: (vaultRoot, from, head) => {
      commitDiffs.push({ from, head })
      return queue.run('index-service-commit-diff', async () => {
        if (failCommitDiffs > 0) {
          failCommitDiffs -= 1
          return { changes: null, pending: queue.pendingPaths() }
        }
        return { changes: await vaultCommitChanges(runGit, vaultRoot, from, head), pending: queue.pendingPaths() }
      })
    },
    isVaultRoot: (candidate) => candidate === root,
    log: () => undefined,
  })
  // Declared after the host (each calls the other only once both exist).
  const queue: VaultWriteQueue = createVaultWriteQueue({
    onCommitHealth: () => undefined,
    readText: async (path) => readFileSync(join(root, path), 'utf8'),
    readBytes: async () => null,
    apply: async (op) => {
      if (op.type !== 'write') throw new Error(`unexpected ${op.type}`)
      mkdirSync(dirname(join(root, op.path)), { recursive: true })
      writeFileSync(join(root, op.path), op.content)
    },
    commit: async (request) => {
      await git(root, 'add', '--all', '--', ...(request.paths === 'all' ? ['.'] : request.paths))
      if ((await runGit(root, ['diff', '--cached', '--quiet'])).code === 0) return { committed: false }
      const parent = await git(root, 'rev-parse', 'HEAD')
      await git(root, ...identity, 'commit', '-q', '-m', `Poutine ${request.kind}`)
      // As main does after every queue commit (reportQueueCommitToIndexService: not awaited,
      // since the host's chain may be waiting on this queue for its catch-up job).
      void host.queueCommitted(root, parent, await git(root, 'rev-parse', 'HEAD'))
      return { committed: true }
    },
    emitChange: (change) => host.queueChanged(root, change.path, change.event),
  }, { autoCommit: true })
  /** Main's vault:watch order: the snapshot job first, then the index service opens the vault. */
  async function openVault() {
    const snapshot = queue.snapshot()
    await host.vaultOpened(root)
    await snapshot
    await host.idle()
    await queue.idle()
  }
  async function taskName(id: string) {
    const service = await utility.service()
    const port = windowPort()
    service.handle({ type: 'connect', portId: `probe_${Math.random()}`, vaultIds: ['vault_outside'] }, [port.servicePort])
    const outcome = await port.read('listRows', { input: { kind: 'task', page: { limit: 50, offset: 0 } } }, 'vault_outside').outcome
    if (!outcome.ok) throw new Error(indexReadMessage(outcome.reason))
    return (outcome.value as { rows: Array<{ id: string; name?: string; title?: string }> }).rows.find((row) => row.id === id)
  }
  /** The commit the index records the vault indexed up to. */
  async function indexedCommit() {
    const service = await utility.service()
    const port = windowPort()
    service.handle({ type: 'connect', portId: `probe_${Math.random()}`, vaultIds: ['vault_outside'] }, [port.servicePort])
    const outcome = await port.read('indexedVaultCommit', {}, 'vault_outside').outcome
    if (!outcome.ok) throw new Error(indexReadMessage(outcome.reason))
    return outcome.value as string | null
  }
  return { host, queue, catchUps, commitDiffs, openVault, taskName, indexedCommit }
}

function serializedTask(fields: { id: string; name: string }) {
  return serializeWorkspaceObject('task', taskRecordFixture(fields), { preserveUnknownFrom: null })
}

let seededTemplate = ''
let seededPath = ''
let seededRevision = ''

beforeAll(async () => {
  seededTemplate = tempFolder('poutine-outside-template-')
  makeVault(seededTemplate, 'vault_outside')
  await git(seededTemplate, 'init', '-q', '--initial-branch=main')
  seededPath = writeVaultObject(seededTemplate, taskRecordFixture({ id: 'task_outside', name: 'Written by Poutine' }))
  await git(seededTemplate, 'add', '-A')
  await git(seededTemplate, ...identity, 'commit', '-q', '-m', 'seed')
  seededRevision = await git(seededTemplate, 'rev-parse', 'HEAD')
})

afterAll(() => {
  if (seededTemplate) removeFolder(seededTemplate)
})

async function seededVault() {
  const root = folder('poutine-outside-vault-')
  cpSync(seededTemplate, root, { recursive: true, preserveTimestamps: true })
  const userData = folder('poutine-outside-userdata-')
  return { root, userData, path: seededPath, seed: seededRevision }
}

describe('the vault-open snapshot (STORE-11)', () => {
  it('commits an edit made while the vault was closed, and the catch-up after it indexes the edit', async () => {
    const { root, userData, path, seed } = await seededVault()
    const first = launch(root, userData)
    await first.openVault()
    expect(first.catchUps).toEqual([null]) // first build: a rebuild that records HEAD
    expect(await first.taskName('task_outside')).toMatchObject({ name: 'Written by Poutine' })
    await first.host.shutdown()

    // While Poutine is closed, another app edits the task file (nothing is committed).
    writeVaultObject(root, taskRecordFixture({ id: 'task_outside', name: 'Edited in another app' }))

    const second = launch(root, userData)
    await second.openVault()
    // The snapshot committed the edit as Poutine's own commit…
    expect(await git(root, 'log', '--format=%s')).toBe('Poutine snapshot\nseed')
    expect(await git(root, 'diff', '--name-only', seed, 'HEAD')).toBe(path)
    expect(await git(root, 'status', '--porcelain')).toBe('')
    // …before the catch-up read its diff from the recorded commit, so the index has the edit.
    expect(second.catchUps).toEqual([seed])
    expect(await second.taskName('task_outside')).toMatchObject({ name: 'Edited in another app' })
    await second.host.shutdown()
  })

  it('indexes an edit made while the vault is open once a later snapshot commits it, and records that commit', async () => {
    const { root, userData, path } = await seededVault()
    const app = launch(root, userData)
    await app.openVault()
    const before = await app.host.stats()
    // An edit made while Poutine runs, committed by a later snapshot (window focus, the 5-minute timer).
    writeVaultObject(root, taskRecordFixture({ id: 'task_outside', name: 'Edited while Poutine ran' }))
    await app.queue.snapshot()
    await app.host.idle()
    expect(await git(root, 'status', '--porcelain')).toBe('')
    const head = await git(root, 'rev-parse', 'HEAD')
    // The commit's diff from the recorded commit held the edit: it was read before the commit was recorded.
    expect(await app.taskName('task_outside')).toMatchObject({ name: 'Edited while Poutine ran' })
    expect(await app.indexedCommit()).toBe(head)
    const after = await app.host.stats()
    expect(after.rebuilds).toBe(before.rebuilds)
    expect(after.writeBatches - before.writeBatches).toBe(1)
    expect(after.indexedPaths.vault_outside?.[path]).toBe(1)
    await app.host.shutdown()
  })

  it('reads a normal save once: its commit is recorded with no second read (S21e)', async () => {
    const { root, userData } = await seededVault()
    const app = launch(root, userData)
    await app.openVault()
    const before = await app.host.stats()
    const content = serializedTask({ id: 'task_saved', name: 'Saved in Poutine' })
    await app.queue.write({ path: 'task/task_saved.toml', content })
    await app.queue.drain()
    await app.host.idle()
    await app.queue.idle()
    const head = await git(root, 'rev-parse', 'HEAD')
    expect(app.commitDiffs.at(-1)?.head).toBe(head)
    expect(await app.indexedCommit()).toBe(head)
    const after = await app.host.stats()
    // The queue's batch reads the save; the commit records with no batch.
    expect(after.writeBatches - before.writeBatches).toBe(1)
    expect(after.indexedPaths.vault_outside?.['task/task_saved.toml']).toBe(1)
    expect(await app.taskName('task_saved')).toMatchObject({ name: 'Saved in Poutine' })
    await app.host.shutdown()
  })

  it('records nothing when a commit can not be diffed; the next catch-up from the recorded commit indexes it', async () => {
    const { root, userData, seed } = await seededVault()
    const app = launch(root, userData, { failCommitDiffs: 1 })
    await app.openVault()
    writeVaultObject(root, taskRecordFixture({ id: 'task_outside', name: 'Edited while Poutine ran' }))
    await app.queue.snapshot()
    await app.host.idle()
    // Not advanced: the index never claims a commit it did not read.
    expect(await app.indexedCommit()).toBe(seed)
    expect(await app.taskName('task_outside')).toMatchObject({ name: 'Written by Poutine' })
    await app.host.shutdown()

    const next = launch(root, userData)
    await next.openVault()
    expect(next.catchUps).toEqual([seed])
    expect(await next.taskName('task_outside')).toMatchObject({ name: 'Edited while Poutine ran' })
    expect(await next.indexedCommit()).toBe(await git(root, 'rev-parse', 'HEAD'))
    await next.host.shutdown()
  })
})
