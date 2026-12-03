import fc from 'fast-check'
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { vaultPathForObject } from '../domain/objectSchemas'
import { vaultChangeEvent } from '../domain/vaultChangeEvents'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from '../services/readModel/client/ops'
import type { ListQueryInput, ReadModelListKind } from '../services/readModel/types'
import { createWorkspaceIndex } from '../test/nodeSqliteIndex'
import { runInProcessRequest } from '../test/inProcessReadModelTransport'
import { testDeviceIndex } from '../test/deviceIndexTestService'
import { installMultiVaultApi, type MultiVaultTestApi } from '../test/multiVaultTestApi'
import { assertProperty, operationSequence, propertyTestTimeout } from '../test/propertyTesting'
import { createTestVault, seededTask, type TestVault } from '../test/testVaultFactory'
import { readModelSourcesFor } from './mountedVaultRuntime'
import { createMountedVaultSession, type MountedVaultSession } from './mountedVaultSession'
import { seededTaskRecord } from '../test/recordFixtures'
import { at } from '../test/at';
import { canonicalVaultRoot } from '../domain/vaultEventRouting'

/**
 * Model-based test of the multi-vault session (M1/M2): random mounts, unmounts,
 * primary switches, creations and edits in vault A/B/C (through the mounted
 * runtime, or on disk while it is unmounted), external edits routed by the watcher,
 * cross-vault write attempts, and merged-list reads — against the REAL mounted-vault
 * session, per-vault runtimes and write coordinators over the device index (one
 * `window.poutine` serving every vault, logging each file access; one device index
 * holding every vault, READ-6).
 *
 * Invariants after every step:
 *   - a vault's runtime reads and writes only its own folder; a write aimed at
 *     another vault's root is refused and leaves that vault untouched;
 *   - the device index holds exactly each mounted vault's tasks under that vault;
 *   - the session task list (one SQL read over the mounted vaults) equals the union of
 *     the mounted vaults, in the order a single index holding all of them gives
 *     (pinned, urgent, then the sort) — paged by offset at a random page size and
 *     through a larger limit: never a skipped or duplicated row, and the same rows
 *     whichever vault is primary;
 *   - session search hits, paged by offset, equal that index's hits.
 */

const vaultIds = ['vault_alpha', 'vault_beta', 'vault_gamma'] as const
type VaultSlot = 0 | 1 | 2
type TaskFields = { name: string; pinned: boolean; urgent: boolean; dueDate: string; updatedAt: string }

const vaultSlotArb = fc.constantFrom<VaultSlot>(0, 1, 2)
const taskFieldsArb = fc.record({
  name: fc.constantFrom('alpha plan', 'Beta plan', 'beta review', 'Gamma'),
  pinned: fc.boolean(),
  urgent: fc.boolean(),
  dueDate: fc.constantFrom('', '2026-05-01', '2026-06-01'),
})
const sortArb = fc.constantFrom<ListQueryInput<'task'>['sort']>(
  undefined,
  [{ field: 'updatedAt', direction: 'desc' }],
  [{ field: 'name', direction: 'asc' }],
  [{ field: 'dueDate', direction: 'asc' }],
  [{ field: 'createdAt', direction: 'desc' }],
)

type Op =
  | { op: 'mount'; vault: VaultSlot }
  | { op: 'unmount'; vault: VaultSlot }
  | { op: 'switchPrimary'; vault: VaultSlot }
  | { op: 'create'; vault: VaultSlot; task: Omit<TaskFields, 'updatedAt'> }
  | { op: 'edit'; vault: VaultSlot; pick: number; task: Omit<TaskFields, 'updatedAt'> }
  | { op: 'externalEdit'; vault: VaultSlot; pick: number; task: Omit<TaskFields, 'updatedAt'> }
  | { op: 'crossWrite'; from: VaultSlot; to: VaultSlot }
  | { op: 'list'; sort: ListQueryInput<'task'>['sort']; pageSize: number }

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ op: fc.constant('mount' as const), vault: vaultSlotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('unmount' as const), vault: vaultSlotArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('switchPrimary' as const), vault: vaultSlotArb }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constant('create' as const), vault: vaultSlotArb, task: taskFieldsArb }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('edit' as const), vault: vaultSlotArb, pick: fc.nat(), task: taskFieldsArb }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('externalEdit' as const), vault: vaultSlotArb, pick: fc.nat(), task: taskFieldsArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('crossWrite' as const), from: vaultSlotArb, to: vaultSlotArb }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('list' as const), sort: sortArb, pageSize: fc.integer({ min: 1, max: 4 }) }) },
)

type Model = {
  /** Tasks on disk per vault. */
  tasks: Array<Map<string, TaskFields & { createdAt: string }>>
  /** Mounted vaults, in mount order. */
  mounted: VaultSlot[]
  /** Order the session query source lists vaults in (primary first). */
  primary: VaultSlot | null
  clock: number
  created: number
}

type World = { vaults: TestVault[]; api: MultiVaultTestApi; session: MountedVaultSession; model: Model }

function settingsYaml(vaultId: string) {
  return `format: poutine.settings.v1\nvaultId: ${vaultId}\ncreatedAt: "2026-09-01T00:00:00.000Z"\nname: ${vaultId}\nsystemPrompt: ""\n`
}

function tick(model: Model) {
  model.clock += 1
  return new Date(Date.UTC(2026, 6, 1, 0, 0, model.clock)).toISOString()
}



function onlyTouched(world: World, slot: VaultSlot, from: number) {
  const root = canonicalVaultRoot(at(world.vaults, slot).root)
  return world.api.accessLog.slice(from).every((entry) => {
    const path = canonicalVaultRoot(entry.path)
    return path === root || path.startsWith(`${root}/`)
  })
}

/** One read of the device index, as the window's read-model client asks it. */
function readOp<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, scope: string | string[]): Promise<ReadModelOpResult<N>> {
  return testDeviceIndex().read(op, args, scope)
}

/** The session scope in the order the app builds it (primary first). */
function sessionScope(world: World): string[] {
  const primary = world.model.primary === null ? null : vaultIds[world.model.primary]
  return [...readModelSourcesFor(world.session.getSnapshot())].sort((a, b) => Number(b.vaultId === primary) - Number(a.vaultId === primary)).map((source) => source.vaultId)
}

const allTasks = (page: { limit: number; offset: number }, sort: ListQueryInput<'task'>['sort']) => ({ input: { kind: 'task', page, ...(sort ? { sort } : {}) } as ListQueryInput<ReadModelListKind> })

/** The list (and "plan" search) of one index holding every mounted vault's tasks. */
async function referenceOrder(world: World, sort: ListQueryInput<'task'>['sort']) {
  const objects = world.model.mounted.flatMap((slot) => [...at(world.model.tasks, slot)].map(([id, fields]) => seededTaskRecord(id, fields)))
  const { index } = await createWorkspaceIndex('/reference', [], [], objects)
  const sources = [{ vaultId: index.vaultId, index }]
  try {
    const list = runInProcessRequest(sources, { op: 'listRows', args: allTasks({ limit: 1000, offset: 0 }, sort), scope: index.vaultId }) as ReadModelOpResult<'listRows'>
    const search = runInProcessRequest(sources, { op: 'globalSearchRows', args: { query: 'plan', options: { kinds: ['task'], limit: 1000 } }, scope: index.vaultId }) as ReadModelOpResult<'globalSearchRows'>
    return { list: list.rows.map((row) => row.id), search: search.map((row) => row.id) }
  } finally {
    index.db.close()
  }
}

function byCodePoint(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

async function checkLists(world: World, sort: ListQueryInput<'task'>['sort'], pageSize: number) {
  const scope = sessionScope(world)
  if (scope.length === 0) return { listedIds: [] as string[], referenceIds: [] as string[], searchIds: [] as string[], referenceSearchIds: [] as string[] }
  const reference = await referenceOrder(world, sort)
  const expected = reference.list
  // 0. Session search, paged by offset.
  const found: string[] = []
  for (let offset = 0; offset < reference.search.length + pageSize; offset += pageSize) {
    found.push(...(await readOp('globalSearchRows', { query: 'plan', options: { kinds: ['task'], limit: pageSize, offset } }, scope)).map((row) => row.id))
  }
  expect(found, `search paged by offset (page size ${pageSize})`).toEqual(reference.search)
  // 1. The main lists' session read: "load more" by offset.
  const listRows = async (page: { limit: number; offset: number }) => (await readOp('listRows', allTasks(page, sort), scope)).rows.map((row) => row.id)
  const byOffset: string[] = []
  for (let offset = 0; offset < expected.length + pageSize; offset += pageSize) {
    const page = await readOp('listRows', allTasks({ limit: pageSize, offset }, sort), scope)
    expect(page.totalCount).toBe(expected.length)
    byOffset.push(...page.rows.map((row) => row.id))
  }
  expect(byOffset, `offset paging (page size ${pageSize}, sort ${JSON.stringify(sort)})`).toEqual(expected)
  // 2. One larger limit ("load more" by limit).
  expect(await listRows({ limit: expected.length + 5, offset: 0 }), 'one larger limit').toEqual(expected)
  return { listedIds: byOffset, referenceIds: expected, searchIds: found, referenceSearchIds: reference.search }
}

async function checkRuntimes(world: World) {
  const snapshot = world.session.getSnapshot()
  expect([...snapshot.runtimes.keys()].sort()).toEqual(world.model.mounted.map((slot) => vaultIds[slot]).sort())
  for (const slot of world.model.mounted) {
    const ids = ((await readOp('persistedObjectIds', {}, vaultIds[slot])) ?? []).filter((id) => id.startsWith('task_')).sort()
    expect(ids, `${vaultIds[slot]} holds exactly its tasks in the device index`).toEqual([...at(world.model.tasks, slot).keys()].sort())
  }
}

function pickTask(model: Model, slot: VaultSlot, pick: number) {
  const ids = [...at(model.tasks, slot).keys()].sort()
  return ids.length === 0 ? null : ids[pick % ids.length]
}

async function runOp(world: World, op: Op) {
  const { model, session } = world
  switch (op.op) {
    case 'mount': {
      const from = world.api.accessLog.length
      await session.mount(at(world.vaults, op.vault).root)
      expect(onlyTouched(world, op.vault, from), 'mounting reads only that vault').toBe(true)
      if (!model.mounted.includes(op.vault)) model.mounted.push(op.vault)
      if (model.primary === null) model.primary = op.vault
      return
    }
    case 'unmount': {
      if (!model.mounted.includes(op.vault)) return
      await session.unmount(vaultIds[op.vault])
      model.mounted = model.mounted.filter((slot) => slot !== op.vault)
      if (model.primary === op.vault) model.primary = model.mounted[0] ?? null
      return
    }
    case 'switchPrimary': {
      if (model.mounted.includes(op.vault)) model.primary = op.vault
      return
    }
    case 'create':
    case 'edit': {
      const id = op.op === 'create' ? `task_${vaultIds[op.vault].slice(6, 9)}${String(++model.created).padStart(5, '0')}` : pickTask(model, op.vault, op.pick)
      if (!id) return
      const createdAt = at(model.tasks, op.vault).get(id)?.createdAt ?? tick(model)
      const fields = { ...op.task, createdAt, updatedAt: tick(model) }
      const runtime = session.runtime(vaultIds[op.vault])
      const root = at(world.vaults, op.vault).root
      if (runtime) {
        const from = world.api.accessLog.length
        await runtime.writeCoordinator.saveObject(root, 'task', seededTaskRecord(id, fields))
        expect(onlyTouched(world, op.vault, from), `a write in ${vaultIds[op.vault]} touches only that vault`).toBe(true)
      } else {
        // Not mounted: a sync from another device wrote it; main reports the sync's paths to
        // the device index (it indexes every vault, mounted in a window or not).
        at(world.vaults, op.vault).writeObject('task', seededTaskRecord(id, fields))
        await testDeviceIndex().syncChanged(root, [{ path: vaultPathForObject('task', id), status: 'M' }])
      }
      at(model.tasks, op.vault).set(id, fields)
      return
    }
    case 'externalEdit': {
      const id = pickTask(model, op.vault, op.pick)
      const runtime = session.runtime(vaultIds[op.vault])
      if (!id || !runtime) return
      const fields = { ...op.task, createdAt: at(model.tasks, op.vault).get(id)!.createdAt, updatedAt: tick(model) }
      const vault = at(world.vaults, op.vault)
      vault.writeObject('task', seededTaskRecord(id, fields))
      at(model.tasks, op.vault).set(id, fields)
      const from = world.api.accessLog.length
      world.api.emitVaultChanged(vault.root, [vaultChangeEvent(vault.root, vaultPathForObject('task', id), 'change', 'external', { vaultId: vaultIds[op.vault] })])
      await waitFor(async () => {
        const rows = (await readOp('listRows', allTasks({ limit: 1000, offset: 0 }, undefined), vaultIds[op.vault])).rows
        expect(rows.find((row) => row.id === id)?.updatedAt).toBe(fields.updatedAt)
      })
      expect(onlyTouched(world, op.vault, from), 'an external edit reloads only its vault').toBe(true)
      return
    }
    case 'crossWrite': {
      const runtime = session.runtime(vaultIds[op.from])
      if (!runtime || op.from === op.to) return
      const target = at(world.vaults, op.to)
      const before = target.listFiles().map((file) => file.path).join('\n')
      await expect(runtime.writeCoordinator.saveObject(target.root, 'task', seededTask({ id: 'task_cross00001', name: 'Cross-vault write', projectId: undefined })))
        .rejects.toThrow(/another vault/u)
      expect(target.listFiles().map((file) => file.path).join('\n'), 'a refused cross-vault write leaves the target untouched').toBe(before)
      return
    }
    case 'list':
      await checkLists(world, op.sort, op.pageSize)
      return
  }
}

let active: { session: MountedVaultSession } | null = null

afterEach(async () => {
  await active?.session.dispose()
  active = null
})

async function runScenario(ops: readonly Op[]) {
  const vaults = vaultIds.map((vaultId) => {
    const vault = createTestVault({ cleanup: false })
    vault.writeSettings('settings.yaml', settingsYaml(vaultId))
    return vault
  })
  const api = installMultiVaultApi(vaults)
  const session = createMountedVaultSession()
  active = { session }
  const world: World = { vaults, api, session, model: { tasks: vaultIds.map(() => new Map()), mounted: [], primary: null, clock: 0, created: 0 } }
  try {
    for (const [step, op] of ops.entries()) {
      try {
        await runOp(world, op)
        await checkRuntimes(world)
      } catch (error) {
        throw new Error(`step ${step} ${JSON.stringify(op)}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
      }
    }
    const lists = await checkLists(world, undefined, 2)
    const snapshot = world.session.getSnapshot()
    return {
      ...lists,
      runtimeVaultIds: [...snapshot.runtimes.keys()].sort(byCodePoint),
      mountedVaultIds: world.model.mounted.map((slot) => vaultIds[slot]).sort(byCodePoint),
    }
  } finally {
    await session.dispose()
    active = null
    api.release()
    for (const vault of vaults) vault.cleanup()
  }
}

/** Own save, unmount, a sync edit on disk, remount, then an edit of the remounted copy. The pre-unmount save base stayed and made a false conflict (POUTINE_PROP_SEED=1448722352). */
const remountAfterSyncEdit: Op[] = [
  { op: 'create', vault: 2, task: { name: 'alpha plan', pinned: false, urgent: false, dueDate: '' } },
  { op: 'mount', vault: 2 },
  { op: 'edit', vault: 2, pick: 0, task: { name: 'alpha plan', pinned: false, urgent: false, dueDate: '' } },
  { op: 'unmount', vault: 2 },
  { op: 'edit', vault: 2, pick: 0, task: { name: 'alpha plan', pinned: false, urgent: false, dueDate: '2026-06-01' } },
  { op: 'mount', vault: 2 },
  { op: 'edit', vault: 2, pick: 0, task: { name: 'alpha plan', pinned: false, urgent: false, dueDate: '2026-05-01' } },
]

/** Eighteen creates, then the next run's empty vault deletes them. FTS5 merges 16 one-write segments into one, whose deletes write tombstones (POUTINE_PROP_SEED=659778345 on node >= 26.8). */
const ftsSegmentDeletes: Op[] = [
  { op: 'mount', vault: 0 },
  ...Array.from({ length: 18 }, (_, index): Op => ({ op: 'create', vault: 0, task: { name: `plan ${index}`, pinned: false, urgent: false, dueDate: '' } })),
]

const mountThenUnmount: Op[] = [{ op: 'mount', vault: 0 }, { op: 'unmount', vault: 0 }]

describe('multi-vault session: model-based', () => {
  it('no cross-vault reads or writes; merged lists are the union, paged without skips or duplicates', async () => {
    const shown = await runScenario(remountAfterSyncEdit)
    expect(shown.listedIds, 'merged list is the union, paged without skips or duplicates').toEqual(shown.referenceIds)
    expect(shown.searchIds, 'paged search hits').toEqual(shown.referenceSearchIds)
    expect(shown.runtimeVaultIds, 'a runtime exists exactly for each mounted vault').toEqual(shown.mountedVaultIds)
    await assertProperty(
      'multi-vault session',
      fc.asyncProperty(operationSequence(opArb, 20), async (ops) => {
        const run = await runScenario(ops)
        expect(run.listedIds, 'merged list is the union, paged without skips or duplicates').toEqual(run.referenceIds)
        expect(run.searchIds, 'paged search hits').toEqual(run.referenceSearchIds)
        expect(run.runtimeVaultIds, 'a runtime exists exactly for each mounted vault').toEqual(run.mountedVaultIds)
      }),
      {
        runs: 8,
        deepRuns: 400,
        examples: [[remountAfterSyncEdit], [ftsSegmentDeletes], [mountThenUnmount]],
      },
    )
  }, propertyTestTimeout())
})
