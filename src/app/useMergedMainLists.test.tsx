import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultObjectListFiltersByKind } from '../domain/objectListConfig'
import { createTestVault, seededNote, seededPerson, seededTask } from '../test/testVaultFactory'
import type { WorkspaceObject } from '../domain/types'
import { openNodeSqliteConnection } from '../services/readModel/nodeSqliteConnection'
import { installPoutineIndexSchema, openPoutineIndex } from '../services/sqliteIndex'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { testReadModelView } from '../test/readModelTestClient'
import type { NoteListRow } from '../services/readModel'
import { installMultiVaultApi } from '../test/multiVaultTestApi'
import type { BundledObjectReadModelListRows } from './objectReadModelListBundles'
import { createMountedVaultSession, type MountedVaultSession } from './mountedVaultSession'
import { rowVaultId } from './rowVaultId'
import { mergedListRows, useMergedMainLists } from './useMergedMainLists'
import type { ListVaultControls } from './listVaultControls'
import { at } from '../test/at';

async function vault(vaultId: string, notes: string[]) {
  const test = createTestVault({ objects: notes.map((id) => ({ kind: 'note' as const, object: seededNote({ id, body: `# ${id}` }) })) })
  test.writeSettings('settings.yaml', `format: poutine.settings.v1\nvaultId: ${vaultId}\nname: ${vaultId}\nsystemPrompt: ""\n`)
  await test.rebuildIndex()
  return test
}

/** The mounted vaults' rows in one database (as the device index holds them), for a synchronous test view. */
function deviceIndexOf(vaults: Record<string, { root: string; objects: WorkspaceObject[] }>) {
  const conn = openNodeSqliteConnection()
  installPoutineIndexSchema(conn)
  return Object.fromEntries(Object.entries(vaults).map(([vaultId, { root, objects }]) => {
    const index = openPoutineIndex(conn, { vaultId, schemaInstalled: true })
    index.indexWorkspace([], [], objects, root)
    return [vaultId, index]
  }))
}

const notesOf = (ids: string[]) => ids.map((id) => seededNote({ id, body: `# ${id}` }) as WorkspaceObject)

let session: MountedVaultSession | null = null
afterEach(async () => {
  await session?.dispose()
  session = null
})

describe('useMergedMainLists paging and vault filter (M2 step 7)', () => {
  it('asks each merged list for its paged limit, reports what is left, and honours the vault filter', async () => {
    const a = await vault('vault_alpha', ['note_alpha01', 'note_alpha02'])
    const b = await vault('vault_beta', ['note_beta001', 'note_beta002'])
    installMultiVaultApi([a, b])
    session = createMountedVaultSession()
    await session.mount(a.root)
    await session.mount(b.root)
    const scope = [...session.getSnapshot().runtimes.keys()]
    expect(scope).toEqual(['vault_alpha', 'vault_beta'])
    const indexes = deviceIndexOf({ vault_alpha: { root: a.root, objects: notesOf(['note_alpha01', 'note_alpha02']) }, vault_beta: { root: b.root, objects: notesOf(['note_beta001', 'note_beta002']) } })
    const merged = testReadModelView(at(indexes, 'vault_alpha'), { vaultId: 'vault_alpha', others: { vault_beta: at(indexes, 'vault_beta') }, scope })
    const betaOnly = merged.withScope(['vault_beta'])
    const loadMore = vi.fn()
    const listVaults = (filter: string): ListVaultControls => ({
      vaults: [{ vaultId: 'vault_alpha', name: 'Alpha' }, { vaultId: 'vault_beta', name: 'Beta' }],
      primaryVaultId: 'vault_alpha',
      // The notes section's primary list panel keys its own vault filter (APP-2).
      filterFor: (listId) => (listId === 'list:notes' ? filter : ''),
      setFilter: vi.fn(),
      createIn: vi.fn(),
      viewFor: (listId) => (listId === 'list:notes' && filter ? betaOnly : merged),
      searchVaults: () => [{ vaultId: 'vault_alpha' }, { vaultId: 'vault_beta' }],
      paging: { limitFor: () => 1, loadMore },
    })
    const input = {
      sessionView: merged,
      primaryView: merged.withScope('vault_alpha'),
      workspaceSearch: {},
      objectListFiltersByKind: defaultObjectListFiltersByKind(),
      taskListToday: '2026-09-27',
      globalSearchQuery: '',
      globalSearchFilters: {},
    }

    const all = renderHook(() => useMergedMainLists({ ...input, listVaults: listVaults('') }))
    expect(all.result.current.rows?.note).toHaveLength(1)
    expect(all.result.current.mergedListMore?.note).toMatchObject({ totalCount: 4 })
    all.result.current.mergedListMore?.note?.onLoadMore()
    expect(loadMore).toHaveBeenCalledWith('note', expect.any(String))

    const filtered = renderHook(() => useMergedMainLists({ ...input, listVaults: listVaults('vault_beta') }))
    expect(filtered.result.current.rows?.note?.map((row) => rowVaultId(row))).toEqual(['vault_beta'])
    expect(filtered.result.current.mergedListMore?.note).toMatchObject({ totalCount: 2 })
  })
})

describe('useMergedMainLists natural-language people across vaults (M2)', () => {
  it('resolves a named person in each row\'s own vault, where the person has a different id', async () => {
    const people = (prefix: string) => [
      { kind: 'person' as const, object: seededPerson({ id: `person_${prefix}_riley`, firstName: 'Riley', lastName: 'Example' }) },
      { kind: 'task' as const, object: seededTask({ id: `task_${prefix}_mine`, name: `${prefix} assigned`, assignees: [`person_${prefix}_riley`] }) },
      { kind: 'task' as const, object: seededTask({ id: `task_${prefix}_other`, name: `${prefix} unassigned`, assignees: [] }) },
    ]
    const peopleVault = async (vaultId: string, objects: ReturnType<typeof people>) => {
      const test = createTestVault({ objects })
      test.writeSettings('settings.yaml', `format: poutine.settings.v1\nvaultId: ${vaultId}\nname: ${vaultId}\nsystemPrompt: ""\n`)
      await test.rebuildIndex()
      return test
    }
    const a = await peopleVault('vault_alpha', people('alpha'))
    const b = await peopleVault('vault_beta', people('beta'))
    const c = await peopleVault('vault_gamma', [{ kind: 'task' as const, object: seededTask({ id: 'task_gamma_any', name: 'gamma task', assignees: [] }) }])
    installMultiVaultApi([a, b, c])
    session = createMountedVaultSession()
    await session.mount(a.root)
    await session.mount(b.root)
    await session.mount(c.root)
    const objectsOf = (seeds: Array<{ object: unknown }>) => seeds.map((seed) => seed.object as WorkspaceObject)
    const indexes = deviceIndexOf({
      vault_alpha: { root: a.root, objects: objectsOf(people('alpha')) },
      vault_beta: { root: b.root, objects: objectsOf(people('beta')) },
      vault_gamma: { root: c.root, objects: [seededTask({ id: 'task_gamma_any', name: 'gamma task', assignees: [] }) as WorkspaceObject] },
    })
    const merged = testReadModelView(at(indexes, 'vault_alpha'), { vaultId: 'vault_alpha', others: { vault_beta: at(indexes, 'vault_beta'), vault_gamma: at(indexes, 'vault_gamma') }, scope: ['vault_alpha', 'vault_beta', 'vault_gamma'] })
    const listVaults: ListVaultControls = {
      vaults: [{ vaultId: 'vault_alpha', name: 'Alpha' }, { vaultId: 'vault_beta', name: 'Beta' }, { vaultId: 'vault_gamma', name: 'Gamma' }],
      primaryVaultId: 'vault_alpha',
      filterFor: () => '',
      setFilter: vi.fn(),
      createIn: vi.fn(),
      viewFor: () => merged,
      searchVaults: () => [{ vaultId: 'vault_alpha' }, { vaultId: 'vault_beta' }, { vaultId: 'vault_gamma' }],
      paging: { limitFor: () => 50, loadMore: vi.fn() },
    }

    const { result } = renderHook(() => useMergedMainLists({
      sessionView: merged,
      primaryView: merged.withScope('vault_alpha'),
      workspaceSearch: {},
      objectListFiltersByKind: defaultObjectListFiltersByKind(),
      taskListToday: '2026-09-27',
      globalSearchQuery: 'tasks assigned to Riley',
      globalSearchFilters: {},
      listVaults,
    }))

    expect(result.current.globalSearchRows?.map((row) => [rowVaultId(row), row.id]).sort()).toEqual([
      ['vault_alpha', 'task_alpha_mine'],
      ['vault_beta', 'task_beta_mine'],
    ])
  })
})

describe('useMergedMainLists paging with one vault mounted', () => {
  const noteRow = (index: number) => ({
    id: `note_${index}`, path: `/vault/note/note_${index}.md`, kind: 'note', fields: {}, title: `Note ${index}`, name: `Note ${index}`,
    pinned: false, archived: false, createdAt: '2026-09-27T00:00:00.000Z', updatedAt: '2026-09-27T00:00:00.000Z',
  }) as unknown as NoteListRow
  function singleVault(limitFor: (listId: string) => number) {
    const queryListRows = readModelQueryListRowsSpy((input) => {
      const rows = input.kind === 'note' ? Array.from({ length: Math.min(input.page.limit, 612) }, (_unused, index) => noteRow(index)) : []
      return readModelListResult(input, rows as never, { totalCount: input.kind === 'note' ? 612 : 0 })
    })
    const view = readModelQuerySource(queryListRows)
    const loadMore = vi.fn()
    const hook = renderHook(() => useMergedMainLists({
      sessionView: view,
      primaryView: view,
      workspaceSearch: {},
      objectListFiltersByKind: defaultObjectListFiltersByKind(),
      taskListToday: '2026-09-27',
      globalSearchQuery: '',
      globalSearchFilters: {},
      paging: { limitFor, loadMore },
    }))
    return { hook, queryListRows, loadMore }
  }

  it('adds no query on the first page but offers load more once a full page is shown', () => {
    const { hook, queryListRows, loadMore } = singleVault(() => 250)
    expect(queryListRows).not.toHaveBeenCalled()
    expect(hook.result.current.rows?.note).toBeUndefined()
    expect(hook.result.current.mergedListMore?.note).toMatchObject({ pageLimit: 250 })
    hook.result.current.mergedListMore?.note?.onLoadMore()
    expect(loadMore).toHaveBeenCalledWith('note', expect.any(String))
  })

  it('queries the primary index for more rows only for a list that asked for them', () => {
    const { hook, queryListRows } = singleVault((listId) => (listId === 'note' ? 500 : 250))
    expect(queryListRows).toHaveBeenCalledTimes(1)
    expect(queryListRows).toHaveBeenCalledWith(expect.objectContaining({ kind: 'note', page: expect.objectContaining({ limit: 500 }) }))
    expect(hook.result.current.rows?.note).toHaveLength(500)
    expect(hook.result.current.rows?.person).toBeUndefined()
    expect(hook.result.current.mergedListMore?.note).toMatchObject({ totalCount: 612 })
  })

  it('merged rows override only the kinds they carry', () => {
    const derived = { note: [{ id: 'derived_note' }], card: [{ id: 'derived_card' }] } as unknown as BundledObjectReadModelListRows
    const merged = { note: [{ id: 'merged_note' }] } as unknown as Partial<BundledObjectReadModelListRows>
    const rows = mergedListRows(derived, merged)
    expect(rows.card).toBe(derived.card)
    expect(rows.note).toBe(merged.note)
    expect(mergedListRows(derived, undefined)).toEqual(derived)
  })
})
