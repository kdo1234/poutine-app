import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { taskRecordFixture } from '../src/test/recordFixtures'
import type { IndexServiceCommand } from '../src/services/deviceIndex/protocol'
import { indexReadMessage } from '../src/services/readModel/client/indexWireProtocol'
import { stopIndexProcess, createIndexServiceHost, type UtilityProcessLike } from './indexServiceHost'
import { inProcessUtilityProcess, makeVault, removeFolder, stopInProcessIndexServices, tempFolder, windowPort, writeVaultObject } from './testFixtures/indexServiceFixtures'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'
import { vaultKeyForRoot } from './vaultIdentityOnDisk'
import type { VaultChangesSince, VaultCommitChanges } from './vaultGitCatchUp'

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

const head1 = '1'.repeat(40)
const head2 = '2'.repeat(40)

function hostFor(options: { roots: string[]; userData?: string; changesSince?: (root: string, since: string | null) => VaultChangesSince; commitChanges?: (root: string, from: string, head: string) => VaultCommitChanges; utility?: UtilityProcessLike; vaultIdForRoot?: (root: string) => Promise<string>; stopProcess?: (pid: number) => Promise<void> }) {
  const userData = options.userData ?? folder('poutine-host-userdata-')
  const sent: IndexServiceCommand[] = []
  const utility = inProcessUtilityProcess(sent)
  const forked = options.utility ?? utility
  const catchUps: Array<{ root: string; since: string | null }> = []
  const commitDiffs: Array<{ from: string; head: string }> = []
  const host = createIndexServiceHost({
    fork: () => forked,
    stopProcess: options.stopProcess,
    start: () => ({ type: 'start', folder: userData }),
    vaultIdForRoot: options.vaultIdForRoot ?? vaultKeyForRoot,
    changesSince: async (root, since) => {
      catchUps.push({ root, since })
      return options.changesSince?.(root, since) ?? { head: head1, changes: null, pending: [] }
    },
    commitChanges: async (root, from, head) => {
      commitDiffs.push({ from, head })
      return options.commitChanges?.(root, from, head) ?? { changes: [], pending: [] }
    },
    isVaultRoot: (root) => options.roots.includes(root),
    log: () => undefined,
  })
  return { host, sent, utility, catchUps, commitDiffs, userData }
}

/** A utility that replies in-process. The real service cannot emit a Windows path on this Mac. */
function scriptedUtility(reply: (command: IndexServiceCommand) => unknown): UtilityProcessLike {
  const listeners: Array<(message: unknown) => void> = []
  return {
    postMessage(message) {
      const command = message as IndexServiceCommand & { requestId?: number }
      if (command.requestId == null) return
      let answer: Record<string, unknown>
      try {
        answer = { ok: true, value: reply(command) }
      } catch {
        answer = { ok: false, reason: 'failed' }
      }
      for (const listener of listeners) listener({ type: 'reply', requestId: command.requestId, ...answer })
    },
    on(event, listener) {
      if (event === 'message') listeners.push(listener as (message: unknown) => void)
    },
    pid: 7001,
  }
}

async function taskIds(utility: ReturnType<typeof inProcessUtilityProcess>, vaultId: string) {
  const service = await utility.service()
  const port = windowPort()
  service.handle({ type: 'connect', portId: `probe_${Math.random()}`, vaultIds: [vaultId] }, [port.servicePort])
  const outcome = await port.read('listRows', { input: { kind: 'task', page: { limit: 50, offset: 0 } } }, vaultId).outcome
  if (!outcome.ok) throw new Error(indexReadMessage(outcome.reason))
  return (outcome.value as { rows: Array<{ id: string }> }).rows.map((row) => row.id)
}

describe('index service host (Electron main side)', () => {
  it('opens a vault with a full rebuild when the index records no commit, then forwards queue writes as one batch per turn', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const { host, sent, utility, catchUps } = hostFor({ roots: [root] })
    writeVaultObject(root, taskRecordFixture({ id: 'task_existing', name: 'Existing' }))
    await host.vaultOpened(root)
    await host.idle()
    expect(catchUps).toEqual([{ root, since: null }])
    expect(sent.map((command) => command.type)).toEqual(['open-vault', 'rebuild', 'stats'])
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(['task_existing'])

    const a = writeVaultObject(root, taskRecordFixture({ id: 'task_a', name: 'A', updatedAt: '2026-07-01T00:00:00.000Z' }))
    const b = writeVaultObject(root, taskRecordFixture({ id: 'task_b', name: 'B', updatedAt: '2026-07-02T00:00:00.000Z' }))
    host.queueChanged(root, a, 'change')
    host.queueChanged(root, b, 'change')
    host.queueChanged(root, a, 'change')
    await host.idle()
    const applies = sent.filter((command): command is Extract<IndexServiceCommand, { type: 'apply' }> => command.type === 'apply')
    expect(applies.map((command) => [command.source, command.changes])).toEqual([['queue', [{ path: a, status: 'M' }, { path: b, status: 'M' }]]])
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(['task_b', 'task_a', 'task_existing'])
    const stats = await host.stats()
    expect(stats.forwardedPaths.vault_alpha).toEqual({ [a]: 1, [b]: 1 })
    expect(stats.indexedPaths.vault_alpha).toEqual({ [a]: 1, [b]: 1 })
  })

  it('catches a known vault up from its recorded commit, and reports a commit only after the writes it holds', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const { host, sent, userData } = hostFor({ roots: [root] })
    await host.vaultOpened(root)
    await host.idle()
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_c', name: 'C' }))
    host.queueChanged(root, path, 'change')
    void host.queueCommitted(root, head1, head2)
    await host.idle()
    const order = sent.map((command) => command.type).filter((type) => type === 'apply' || type === 'committed')
    expect(order).toEqual(['apply', 'committed'])
    await host.shutdown()

    // The next launch catches up from the commit recorded with it.
    const next = hostFor({ roots: [root], userData })
    await next.host.vaultOpened(root)
    await next.host.idle()
    expect(next.catchUps).toEqual([{ root, since: head2 }])
  })

  it('reads the paths a commit changed that no batch read (crash residue), and records the commit with them', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const paths: { saved?: string; outside?: string } = {}
    const { host, sent, utility, commitDiffs } = hostFor({ roots: [root], changesSince: () => ({ head: head1, changes: null, pending: [] }), commitChanges: () => ({ changes: [{ path: paths.saved ?? '', status: 'A' }, { path: paths.outside ?? '', status: 'A' }], pending: [] }) })
    // Built before either file was there.
    await host.vaultOpened(root)
    await host.idle()
    const saved = paths.saved = writeVaultObject(root, taskRecordFixture({ id: 'task_saved', name: 'Saved' }))
    const outside = paths.outside = writeVaultObject(root, taskRecordFixture({ id: 'task_outside', name: 'Edited elsewhere' }))
    const before = (await host.stats()).writeBatches
    host.queueChanged(root, saved, 'change')
    void host.queueCommitted(root, head1, head2)
    await host.idle()
    expect(commitDiffs).toEqual([{ from: head1, head: head2 }])
    const committed = sent.filter((command): command is Extract<IndexServiceCommand, { type: 'committed' }> => command.type === 'committed')
    expect(committed).toMatchObject([{ from: head1, head: head2, changes: [{ path: saved }, { path: outside }] }])
    const stats = await host.stats()
    // The queue's batch read the saved file; the commit reads only the path no batch read (S21e).
    expect(stats.writeBatches - before).toBe(2)
    expect(stats.indexedPaths.vault_alpha).toMatchObject({ [saved]: 1, [outside]: 1 })
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(expect.arrayContaining(['task_saved', 'task_outside']))
    const port = windowPort()
    ;(await utility.service()).handle({ type: 'connect', portId: 'commit_probe', vaultIds: ['vault_alpha'] }, [port.servicePort])
    await expect(port.read('indexedVaultCommit', {}, 'vault_alpha').outcome).resolves.toMatchObject({ ok: true, value: head2 })
  })

  it('catches a commit whose parent is not the recorded commit up from the recorded one', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const head3 = '3'.repeat(40)
    const { host, sent, commitDiffs } = hostFor({ roots: [root], changesSince: () => ({ head: head1, changes: null, pending: [] }) })
    await host.vaultOpened(root)
    await host.idle()
    void host.queueCommitted(root, head2, head3)
    await host.idle()
    expect(commitDiffs).toEqual([{ from: head1, head: head3 }])
    expect(sent.filter((command) => command.type === 'committed')).toMatchObject([{ from: head1, head: head3 }])
  })

  it('records nothing when git cannot say what a commit changed; the next commit diffs from the recorded commit', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const head3 = '3'.repeat(40)
    const outside = 'task/task_outside.toml'
    const answers: VaultCommitChanges[] = [{ changes: null, pending: [] }, { changes: [{ path: outside, status: 'A' }], pending: [] }]
    const { host, sent, utility, commitDiffs } = hostFor({ roots: [root], changesSince: () => ({ head: head1, changes: null, pending: [] }), commitChanges: () => answers.shift() ?? { changes: [], pending: [] } })
    await host.vaultOpened(root)
    await host.idle()
    expect(writeVaultObject(root, taskRecordFixture({ id: 'task_outside', name: 'Edited elsewhere' }))).toBe(outside)
    void host.queueCommitted(root, head1, head2)
    await host.idle()
    expect(sent.filter((command) => command.type === 'committed')).toEqual([])
    void host.queueCommitted(root, head2, head3)
    await host.idle()
    expect(commitDiffs).toEqual([{ from: head1, head: head2 }, { from: head1, head: head3 }])
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(['task_outside'])
  })

  it('applies a catch-up diff with the head it was read at', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_synced', name: 'Synced while closed' }))
    const { host, sent, utility } = hostFor({ roots: [root], changesSince: (_root, since) => since === null ? { head: head1, changes: [{ path, status: 'A' }], pending: [] } : { head: head1, changes: [], pending: [] } })
    await host.vaultOpened(root)
    await host.idle()
    expect(sent.find((command) => command.type === 'apply')).toMatchObject({ source: 'catch-up', head: head1, changes: [{ path, status: 'A' }] })
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(['task_synced'])
  })

  it('indexes a sync report for a vault no window opened, opening and catching it up first, then records the new HEAD', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    // The first open has no commit to start from (a rebuild at head1); after the sync, HEAD is head2.
    const { host, sent, utility, catchUps } = hostFor({ roots: [root], changesSince: (_root, since) => since === null ? { head: head1, changes: null, pending: [] } : { head: head2, changes: [], pending: [] } })
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_peer', name: 'From a peer' }))
    await host.syncChanged(root, [{ path, status: 'A' }])
    await host.idle()
    expect(sent.map((command) => command.type)).toEqual(['open-vault', 'rebuild', 'apply', 'apply', 'stats'])
    expect(sent[2]).toMatchObject({ type: 'apply', source: 'sync' })
    // The catch-up after the sync records HEAD, so the next open diffs from it.
    expect(sent[3]).toMatchObject({ type: 'apply', source: 'catch-up', head: head2, changes: [] })
    expect(catchUps).toEqual([{ root, since: null }, { root, since: head1 }])
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(['task_peer'])
  })

  it('reads a window write between a sync report and its catch-up once, and a pushed file once', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const pending = writeVaultObject(root, taskRecordFixture({ id: 'task_between', name: 'Between' }))
    const reportedPending = writeVaultObject(root, taskRecordFixture({ id: 'task_held', name: 'Held' }))
    const synced = writeVaultObject(root, taskRecordFixture({ id: 'task_synced', name: 'Synced' }))
    const pushed = writeVaultObject(root, taskRecordFixture({ id: 'task_pushed', name: 'Pushed' }))
    const head3 = '3'.repeat(40)
    const { host, sent } = hostFor({
      roots: [root],
      changesSince: (_root, since) => since === null
        ? { head: head1, changes: null, pending: [] }
        : {
            head: head2,
            changes: [{ path: synced, status: 'A' }, { path: pending, status: 'M' }, { path: reportedPending, status: 'M' }, { path: pushed, status: 'A' }],
            pending: [pending, reportedPending],
          },
      // The later snapshot stages the window writes, which are no longer pending. The writer reads
      // one again only if the catch-up forgot the batch that already read it.
      commitChanges: () => ({ changes: [{ path: pending, status: 'A' }, { path: reportedPending, status: 'A' }], pending: [] }),
    })
    await host.vaultOpened(root)
    await host.idle()
    host.queueChanged(root, pending, 'change')
    await host.syncChanged(root, [{ path: synced, status: 'A' }, { path: reportedPending, status: 'A' }])
    await host.idle()
    const catchUpApply = sent.find((command): command is Extract<IndexServiceCommand, { type: 'apply' }> => command.type === 'apply' && command.source === 'catch-up')
    expect(catchUpApply?.changes.map((change) => change.path)).toEqual([pushed])
    expect(catchUpApply?.covered).toEqual([synced])
    void host.queueCommitted(root, head2, head3)
    await host.idle()
    const stats = await host.stats()
    expect(stats.indexedPaths.vault_alpha).toMatchObject({ [pending]: 1, [reportedPending]: 1, [synced]: 1, [pushed]: 1 })
  })

  it('does not treat a sync path whose read failed as already indexed, and does not record HEAD when the re-read fails', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const broken = 'task/task_broken01.toml'
    const reported: { good: string } = { good: '' }
    const { host, sent, utility, userData } = hostFor({
      roots: [root],
      changesSince: (_root, since) => since === null
        ? { head: head1, changes: null, pending: [] }
        : { head: head2, changes: [{ path: reported.good, status: 'A' }, { path: broken, status: 'A' }], pending: [] },
    })
    await host.vaultOpened(root)
    await host.idle()
    reported.good = writeVaultObject(root, taskRecordFixture({ id: 'task_good', name: 'Read' }))
    mkdirSync(join(root, 'task'), { recursive: true })
    writeFileSync(join(root, broken), 'format = "poutine.task.v1"\nname = \n')
    await host.syncChanged(root, [{ path: reported.good, status: 'A' }, { path: broken, status: 'A' }])
    await host.idle()
    const catchUpApply = sent.find((command): command is Extract<IndexServiceCommand, { type: 'apply' }> => command.type === 'apply' && command.source === 'catch-up')
    expect(catchUpApply?.changes.map((change) => change.path)).toEqual([broken])
    expect(catchUpApply?.covered ?? []).not.toContain(broken)
    expect(catchUpApply?.covered).toEqual([reported.good])
    const port = windowPort()
    ;(await utility.service()).handle({ type: 'connect', portId: 'sync_fail_probe', vaultIds: ['vault_alpha'] }, [port.servicePort])
    await expect(port.read('indexedVaultCommit', {}, 'vault_alpha').outcome).resolves.toMatchObject({ ok: true, value: head1 })
    await host.shutdown()
    const next = hostFor({ roots: [root], userData, changesSince: () => ({ head: head2, changes: [], pending: [] }) })
    await next.host.vaultOpened(root)
    await next.host.idle()
    expect(next.catchUps).toEqual([{ root, since: head1 }])
  })

  it('rebuilds a vault whose catch-up apply throws, instead of leaving it failed for good (PF3)', async () => {
    const root = '/vaults/bulk'
    const write = (source: string) => ({ vaultId: 'vault_bulk', source, indexVersion: 1, changed: [], transitions: [], read: 0, deleted: 0, errors: [], walFrames: 0, indexedCommit: head2 })
    const sent: IndexServiceCommand[] = []
    const utility = scriptedUtility((command) => {
      sent.push(command)
      if (command.type === 'open-vault') return { ok: true, vaultId: 'vault_bulk', root, indexedCommit: head1 }
      if (command.type === 'apply') throw new Error('too many SQL variables')
      if (command.type === 'rebuild') return write('rebuild')
      return {}
    })
    const { host } = hostFor({
      roots: [root],
      utility,
      vaultIdForRoot: async () => 'vault_bulk',
      changesSince: () => ({ head: head2, changes: [{ path: 'task/a.toml', status: 'M' }], pending: [] }),
    })
    await host.vaultOpened(root)
    await expect(host.vaultReady(root)).resolves.toEqual({ ok: true, vaultId: 'vault_bulk', readErrors: [] })
    expect(sent.map((command) => command.type).filter((type) => type === 'apply' || type === 'rebuild')).toEqual(['apply', 'rebuild'])
    expect(sent.find((command) => command.type === 'rebuild')).toMatchObject({ head: head2 })
  })

  it('stores a Windows rebuild error as a vault-relative path and clears it when that path is rewritten', async () => {
    const root = 'C:\\Vaults\\Work'
    const broken = 'C:/Vaults/Work/task/a.toml'
    const write = (source: string, errors: Array<{ path: string; message: string }>, indexedCommit: string | null) => ({
      vaultId: 'vault_work', source, indexVersion: 1, changed: [], transitions: [], read: 0, deleted: 0, errors, walFrames: 0, indexedCommit,
    })
    const utility = scriptedUtility((command) => {
      if (command.type === 'open-vault') return { ok: true, vaultId: 'vault_work', root, indexedCommit: null }
      if (command.type === 'rebuild') return write('rebuild', [{ path: broken, message: 'unreadable' }], null)
      if (command.type === 'apply') return write('queue', [], head1)
      return {}
    })
    const { host } = hostFor({
      roots: [root],
      utility,
      vaultIdForRoot: async () => 'vault_work',
      changesSince: () => ({ head: head1, changes: null, pending: [] }),
    })
    const heard: unknown[] = []
    host.onReadErrors((events) => heard.push(...events))
    await host.vaultOpened(root)
    await expect(host.vaultReady(root)).resolves.toEqual({ ok: true, vaultId: 'vault_work', readErrors: [{ path: 'task/a.toml', message: 'unreadable' }] })
    host.queueChanged(root, 'task/a.toml', 'change')
    await host.idle()
    await expect(host.vaultReady(root)).resolves.toEqual({ ok: true, vaultId: 'vault_work', readErrors: [] })
    // SE4: the window hears the error a rebuild found and its clearing live, not only at boot.
    expect(heard).toEqual([
      { key: `vault-read:${root}:task/a.toml`, op: 'raise', code: 'vault-read-failed', subject: { root, path: 'task/a.toml' }, cause: 'unreadable' },
      { key: `vault-read:${root}:task/a.toml`, op: 'resolve', code: 'vault-read-failed', subject: { root, path: 'task/a.toml' } },
    ])
  })

  it('re-reads a sync path that failed when HEAD did not move', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const broken = 'task/task_broken01.toml'
    const { host, sent, utility } = hostFor({ roots: [root], changesSince: () => ({ head: head1, changes: [], pending: [] }) })
    await host.vaultOpened(root)
    await host.idle()
    mkdirSync(join(root, 'task'), { recursive: true })
    writeFileSync(join(root, broken), 'format = "poutine.task.v1"\nname = \n')
    await host.syncChanged(root, [{ path: broken, status: 'A' }])
    await host.idle()
    const catchUps = sent.filter((command): command is Extract<IndexServiceCommand, { type: 'apply' }> => command.type === 'apply' && command.source === 'catch-up')
    expect(catchUps.at(-1)?.changes).toEqual([{ path: broken, status: 'M' }])
    expect(catchUps.at(-1)?.head).toBe(head1)
    const port = windowPort()
    ;(await utility.service()).handle({ type: 'connect', portId: 'unchanged_head', vaultIds: ['vault_alpha'] }, [port.servicePort])
    await expect(port.read('indexedVaultCommit', {}, 'vault_alpha').outcome).resolves.toMatchObject({ ok: true, value: head1 })
  })

  it('answers a window waiting on its vault once it is built, and its writes once they are indexed', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const { host, utility } = hostFor({ roots: [root] })
    writeVaultObject(root, taskRecordFixture({ id: 'task_first', name: 'First' }))
    await expect(host.vaultReady(root)).resolves.toEqual({ ok: true, vaultId: 'vault_alpha', readErrors: [] })
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(['task_first'])
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_second', name: 'Second' }))
    host.queueChanged(root, path, 'change')
    // Read-your-writes: no idle() needed — `indexed` flushes and waits for the batch.
    await expect(host.indexed(root)).resolves.toMatchObject({ vaultId: 'vault_alpha', changed: 1 })
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(expect.arrayContaining(['task_first', 'task_second']))
    await expect(host.vaultReady('/not/a/vault')).resolves.toMatchObject({ ok: false, code: 'not-a-vault' })
  })

  it('forgets a vault the device no longer knows: its rows go, it answers no read, and a later mount builds it afresh', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const other = makeVault(folder('poutine-host-other-'), 'vault_beta')
    const { host, sent, utility } = hostFor({ roots: [root, other] })
    writeVaultObject(root, taskRecordFixture({ id: 'task_first', name: 'First' }))
    writeVaultObject(other, taskRecordFixture({ id: 'task_other', name: 'Other' }))
    await host.vaultReady(root)
    await host.vaultReady(other)
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(['task_first'])

    await expect(host.forgetVault(root)).resolves.toEqual(['vault_alpha'])
    await expect(taskIds(utility, 'vault_alpha')).rejects.toThrow(/no built index/u)
    await expect(taskIds(utility, 'vault_beta')).resolves.toEqual(['task_other'])
    await expect(host.indexed(root)).resolves.toBeNull()

    // Known again (re-added): its first mount rebuilds it from its files.
    const rebuildsBefore = sent.filter((command) => command.type === 'rebuild').length
    await expect(host.vaultReady(root)).resolves.toMatchObject({ ok: true, vaultId: 'vault_alpha' })
    expect(sent.filter((command) => command.type === 'rebuild')).toHaveLength(rebuildsBefore + 1)
    await expect(taskIds(utility, 'vault_alpha')).resolves.toEqual(['task_first'])
  })

  it('keeps reporting a save\'s batch as the vault\'s last change when its commit (which read nothing new) follows it', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const { host } = hostFor({ roots: [root] })
    await host.vaultOpened(root)
    await host.idle()
    const path = writeVaultObject(root, taskRecordFixture({ id: 'task_saved', name: 'Saved' }))
    host.queueChanged(root, path, 'change')
    const saved = await host.indexed(root)
    expect(saved).toMatchObject({ vaultId: 'vault_alpha', changed: 1 })

    // The save's commit: git reports the path the queue's batch already read, so its batch is empty.
    await host.queueCommitted(root, head1, head2)

    // A window that asks only now still waits for its save's index version.
    await expect(host.indexed(root)).resolves.toEqual({ vaultId: 'vault_alpha', indexVersion: saved?.indexVersion, changed: 1 })
  })

  it('reads a vault built before its first commit in full once, so the next commit diffs from the commit that read recorded', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    let born = false
    const { host, sent, commitDiffs, catchUps } = hostFor({ roots: [root], changesSince: () => (born ? { head: head1, changes: null, pending: [] } : { head: null, changes: null, pending: [] }) })
    await host.vaultOpened(root)
    await host.idle()
    const unbornCatchUps = () => catchUps.filter((catchUp) => catchUp.since === null).length
    const atOpen = unbornCatchUps()
    const rebuilds = () => sent.filter((command) => command.type === 'rebuild').length
    const rebuiltAtOpen = rebuilds()

    born = true
    await host.queueCommitted(root, null, head1)
    expect(unbornCatchUps()).toBe(atOpen + 1)
    expect(rebuilds()).toBe(rebuiltAtOpen + 1)

    await host.queueCommitted(root, head1, head2)
    expect(commitDiffs).toEqual([{ from: head1, head: head2 }])
    expect(unbornCatchUps()).toBe(atOpen + 1)
    expect(rebuilds()).toBe(rebuiltAtOpen + 1)
    await host.shutdown()
  })

  it('applies what changed between a build at commit A and a commit B, with no full rebuild', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const paths: { external?: string } = {}
    const { host, sent, commitDiffs } = hostFor({ roots: [root], changesSince: () => ({ head: head1, changes: null, pending: [] }), commitChanges: () => ({ changes: [{ path: paths.external ?? '', status: 'A' }], pending: [] }) })
    await host.vaultOpened(root)
    await host.idle()
    const rebuilds = () => sent.filter((command) => command.type === 'rebuild').length
    const rebuiltAtOpen = rebuilds()
    paths.external = writeVaultObject(root, taskRecordFixture({ id: 'task_external', name: 'External' }))

    await host.queueCommitted(root, head1, head2)

    expect(commitDiffs).toEqual([{ from: head1, head: head2 }])
    expect(sent.some((command) => command.type === 'committed')).toBe(true)
    expect(rebuilds()).toBe(rebuiltAtOpen)
    await host.shutdown()
  })

  it('tells a window its folder is a copy, and rebuilds a vault on request', async () => {
    const original = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const copy = makeVault(folder('poutine-host-copy-'), 'vault_alpha')
    const { host, sent } = hostFor({ roots: [original, copy] })
    await host.vaultReady(original)
    await expect(host.vaultReady(copy)).resolves.toEqual({ ok: false, code: 'vault-root-conflict', vaultId: 'vault_alpha', existingRoot: original })
    await expect(host.rebuild(original)).resolves.toMatchObject({ vaultId: 'vault_alpha' })
    expect(sent.filter((command) => command.type === 'rebuild')).toHaveLength(2)
  })

  it('ignores roots that are not vaults it indexes', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const { host, sent } = hostFor({ roots: [] })
    host.queueChanged(root, 'task/task_x.toml', 'change')
    await host.syncChanged(root, [{ path: 'task/task_x.toml', status: 'M' }])
    await host.vaultOpened(root)
    await host.idle()
    expect(sent).toEqual([])
    expect(host.running()).toBe(false)
  })

  it('answers the copied-vault flow for a copy, and indexes the copy once it has its own identity', async () => {
    const original = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const copy = makeVault(folder('poutine-host-copy-'), 'vault_alpha')
    const { host, sent } = hostFor({ roots: [original, copy] })
    await host.vaultOpened(original)
    await host.vaultOpened(copy)
    await expect(host.copiedVaultOriginal('vault_alpha', copy)).resolves.toBe(original)
    await expect(host.copiedVaultOriginal('vault_alpha', original)).resolves.toBeNull()
    // giveVaultNewIdentity rewrites the copy's settings through the queue.
    makeVault(copy, 'vault_copy')
    host.queueChanged(copy, 'settings/settings.yaml', 'change')
    await host.idle()
    expect(sent.filter((command) => command.type === 'open-vault').map((command) => (command as { vaultId: string }).vaultId)).toEqual(['vault_alpha', 'vault_alpha', 'vault_copy'])
    expect((await host.stats()).vaults.map((vault) => vault.vaultId).sort()).toEqual(['vault_alpha', 'vault_copy'])
  })

  it('re-keys an unstamped vault on its stamp before answering: indexed then vaultReady answer the durable id, the path id retired', async () => {
    const root = folder('poutine-host-unstamped-')
    mkdirSync(join(root, 'settings'), { recursive: true })
    writeFileSync(join(root, 'settings', 'settings.yaml'), 'format: poutine.settings.v1\nname: Test\nsystemPrompt: ""\n')
    writeVaultObject(root, taskRecordFixture({ id: 'task_unstamped_1', name: 'Kept across the stamp' }))
    // The repository: HEAD is head1, and nothing changed since it.
    const { host, utility, sent } = hostFor({ roots: [root], changesSince: (_root, since) => ({ head: head1, changes: since === head1 ? [] : null, pending: [] }) })
    const pathId = await vaultKeyForRoot(root)
    await expect(host.vaultReady(root)).resolves.toMatchObject({ ok: true, vaultId: pathId })
    expect(await taskIds(utility, pathId)).toEqual(['task_unstamped_1'])
    // The window stamps the vault (a queue write), then asks as deviceIndexVaultReady does.
    makeVault(root, 'vault_stamped')
    host.queueChanged(root, 'settings/settings.yaml', 'change')
    await host.indexed(root)
    await expect(host.vaultReady(root)).resolves.toMatchObject({ ok: true, vaultId: 'vault_stamped' })
    expect(await taskIds(utility, 'vault_stamped')).toEqual(['task_unstamped_1'])
    // No stale rows: the id the folder no longer carries answers as a vault the index does not hold.
    await expect(taskIds(utility, pathId)).rejects.toThrow()
    expect((await host.stats()).vaults.map((vault) => vault.vaultId)).toEqual(['vault_stamped'])
    // A first launch is one full build: the stamp re-keys the rows (its recorded commit too),
    // so the open under the durable id catches up from it instead of rebuilding.
    expect(sent.filter((command) => command.type === 'rebuild').map((command) => (command as { vaultId: string }).vaultId)).toEqual([pathId])
    expect((await host.stats()).rebuilds).toBe(1)
  })

  it('keeps one vault when the same folder is named with another spelling, and a stamp on that spelling answers the durable id', async () => {
    const root = folder('poutine-host-win-spell-')
    // A second spelling of this folder: Windows `\` versus `/`, or a trailing separator elsewhere.
    const other = root.includes('\\') ? root.replace(/\\/gu, '/') : `${root}/`
    mkdirSync(join(root, 'settings'), { recursive: true })
    writeFileSync(join(root, 'settings', 'settings.yaml'), 'format: poutine.settings.v1\nname: Test\nsystemPrompt: ""\n')
    writeVaultObject(root, taskRecordFixture({ id: 'task_spell_1', name: 'Kept across the stamp' }))
    const { host, utility } = hostFor({ roots: [root, other], changesSince: (_root, since) => ({ head: head1, changes: since === head1 ? [] : null, pending: [] }) })
    const pathId = await vaultKeyForRoot(root)
    expect(other).not.toBe(root)
    expect(canonicalVaultRoot(other)).toBe(canonicalVaultRoot(root))
    await expect(host.vaultReady(root)).resolves.toMatchObject({ ok: true, vaultId: pathId })
    makeVault(root, 'vault_stamped')
    host.queueChanged(other, 'settings/settings.yaml', 'change')
    await host.indexed(root)
    await expect(host.vaultReady(root)).resolves.toMatchObject({ ok: true, vaultId: 'vault_stamped' })
    expect(await taskIds(utility, 'vault_stamped')).toEqual(['task_spell_1'])
    await expect(taskIds(utility, pathId)).rejects.toThrow()
    expect((await host.stats()).vaults.map((vault) => vault.vaultId)).toEqual(['vault_stamped'])
  })

  it('answers the durable id when the stamp is already on disk and no settings event was queued', async () => {
    const root = folder('poutine-host-stamp-reread-')
    mkdirSync(join(root, 'settings'), { recursive: true })
    writeFileSync(join(root, 'settings', 'settings.yaml'), 'format: poutine.settings.v1\nname: Test\nsystemPrompt: ""\n')
    writeVaultObject(root, taskRecordFixture({ id: 'task_reread_1', name: 'Kept across the stamp' }))
    const { host, utility } = hostFor({ roots: [root], changesSince: (_root, since) => ({ head: head1, changes: since === head1 ? [] : null, pending: [] }) })
    const pathId = await vaultKeyForRoot(root)
    await expect(host.vaultReady(root)).resolves.toMatchObject({ ok: true, vaultId: pathId })
    makeVault(root, 'vault_stamped')
    await expect(host.vaultReady(root)).resolves.toMatchObject({ ok: true, vaultId: 'vault_stamped' })
    expect(await taskIds(utility, 'vault_stamped')).toEqual(['task_reread_1'])
    await expect(taskIds(utility, pathId)).rejects.toThrow()
  })

  it('ends the service when shutdown is not acknowledged before its time limit', async () => {
    const stopped: number[] = []
    const listeners: Array<(message: unknown) => void> = []
    const utility: UtilityProcessLike = {
      postMessage(message) {
        const command = message as IndexServiceCommand & { requestId?: number }
        if (command.type === 'shutdown' || command.requestId == null) return
        for (const listener of listeners) listener({ type: 'reply', requestId: command.requestId, ok: true, value: null })
      },
      on(event, listener) {
        if (event === 'message') listeners.push(listener as (message: unknown) => void)
      },
      pid: 7002,
    }
    const { host } = hostFor({ roots: [], utility, stopProcess: async (pid) => { stopped.push(pid) } })
    await host.checkpoint()
    const started = Date.now()
    await host.shutdown(40)
    expect(stopped).toEqual([7002])
    expect(host.running()).toBe(false)
    expect(Date.now() - started).toBeLessThan(2_000)
  }, 2_000)

  it('reports the files it could not read until a batch reads them again', async () => {
    const root = makeVault(folder('poutine-host-vault-'), 'vault_alpha')
    const { host } = hostFor({ roots: [root] })
    const broken = 'task/task_broken01.toml'
    mkdirSync(join(root, 'task'), { recursive: true })
    writeFileSync(join(root, broken), 'format = "poutine.task.v1"\nname = \n')
    await host.vaultOpened(root)
    const ready = await host.vaultReady(root)
    expect(ready).toMatchObject({ ok: true, vaultId: 'vault_alpha', readErrors: [{ path: broken, message: expect.any(String) }] })

    // The file is fixed and the queue reports it: read again, it is no longer an error.
    writeVaultObject(root, taskRecordFixture({ id: 'task_broken01', name: 'Fixed' }))
    host.queueChanged(root, broken, 'change')
    await host.indexed(root)
    await expect(host.vaultReady(root)).resolves.toEqual({ ok: true, vaultId: 'vault_alpha', readErrors: [] })
  })
})

describe('stopIndexProcess', () => {
  it('ends the service at once on Windows, where nothing else asks it to end', async () => {
    const waited: number[] = []
    const ended: number[] = []
    await stopIndexProcess(4321, { platform: 'win32', alive: () => !ended.includes(4321), wait: async (ms) => { waited.push(ms) }, taskkill: (pid) => { ended.push(pid) } })
    expect(ended).toEqual([4321])
    expect(waited).toEqual([])
  })
})
