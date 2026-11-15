import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { forgetNativePaperEditorSession, rememberNativePaperEditorSession } from '../platform/poutinePaperEditor'
import type { PaperRecord } from '../domain/types'
import type { MountedVaultRuntime, MountedVaultRuntimesApi } from './mountedVaultRuntime'
import { useNativePaperEditorEvents, type NativePaperEditorEventsInput } from './useNativePaperEditorEvents'
import { shownAppError } from '../test/shownAppError'

function paper(id: string): PaperRecord {
  return { ...createBlankObjectRecord('paper', { id }), rows: [] }
}

function dispatch(name: string, detail: unknown) {
  window.dispatchEvent(new CustomEvent(`poutinePaperEditor:${name}`, { detail }))
}

function sideRuntime(page: PaperRecord, saveObject = vi.fn(async () => ({ path: 'paper/x.toml', content: '' }))): MountedVaultRuntime {
  return {
    vaultId: 'vault_side',
    path: '/side',
    records: {
      workspaceObjects: [page],
      persistedObjectIds: new Set([page.id]),
      isWorkspaceObjectPersisted: () => true,
    },
    writeCoordinator: { saveObject } as unknown as MountedVaultRuntime['writeCoordinator'],
  }
}

function runtimes(runtime?: MountedVaultRuntime): MountedVaultRuntimesApi {
  const map = new Map<string, MountedVaultRuntime>()
  if (runtime) map.set(runtime.vaultId, runtime)
  return { primaryVaultId: 'vault_primary', runtimes: map }
}

const emptyById = () => ({ paper: new Map(), person: new Map(), task: new Map(), note: new Map() }) as NativePaperEditorEventsInput['byId']

function input(overrides: Partial<NativePaperEditorEventsInput> = {}): NativePaperEditorEventsInput {
  return {
    workspaceReady: true,
    vaultPath: '/primary',
    byId: emptyById(),
    savePaper: vi.fn(),
    saveObjectMutation: vi.fn(async () => ({ ok: true, entries: [], pending: [], succeeded: [], failed: [], rolledBack: [], unreconciledObjectIds: [] })),
    showAppError: vi.fn(),
    saveManyObjectMutations: vi.fn(async () => ({ ok: true, entries: [], pending: [], succeeded: [], failed: [], rolledBack: [], unreconciledObjectIds: [] })),
    runtimes: runtimes(),
    ...overrides,
  }
}

afterEach(() => {
  forgetNativePaperEditorSession('paper_side')
  forgetNativePaperEditorSession('paper_primary')
})

describe('useNativePaperEditorEvents', () => {
  it('saves a primary paper through the primary draft save', async () => {
    const page = paper('paper_primary')
    const deps = input({ byId: { ...emptyById(), paper: new Map([[page.id, page]]) }, })
    renderHook(() => useNativePaperEditorEvents(deps))

    dispatch('paperSaved', { paperId: page.id, updatedAt: '2026-06-01T00:00:00.000Z' })
    await Promise.resolve()

    expect(deps.savePaper).toHaveBeenCalledWith(expect.objectContaining({ id: page.id, updatedAt: '2026-06-01T00:00:00.000Z' }))
  })

  it('saves a side-vault paper through that vault and not the primary', async () => {
    const page = paper('paper_side')
    const saveObject = vi.fn(async () => ({ path: 'paper/paper_side.toml', content: '' }))
    const runtime = sideRuntime(page, saveObject)
    const deps = input({
      byId: { ...emptyById(), paper: new Map([[page.id, page]]) },
      runtimes: runtimes(runtime),
    })
    rememberNativePaperEditorSession(page.id, { vaultId: 'vault_side', root: '/side' })
    renderHook(() => useNativePaperEditorEvents(deps))

    dispatch('paperSaved', { paperId: page.id, updatedAt: '2026-06-02T00:00:00.000Z' })
    await Promise.resolve()
    await Promise.resolve()

    expect(saveObject).toHaveBeenCalledWith('/side', 'paper', expect.objectContaining({ id: page.id, updatedAt: '2026-06-02T00:00:00.000Z' }))
    expect(deps.savePaper).not.toHaveBeenCalled()
  })

  it('does not write the primary when the editor vault is not mounted', async () => {
    const deps = input()
    rememberNativePaperEditorSession('paper_side', { vaultId: 'vault_gone', root: '/gone' })
    renderHook(() => useNativePaperEditorEvents(deps))

    dispatch('paperSaved', { paperId: 'paper_side', updatedAt: '2026-06-02T00:00:00.000Z' })
    await Promise.resolve()

    expect(deps.savePaper).not.toHaveBeenCalled()
    expect(deps.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'paper/paper_side.toml', message: 'This vault is not open on this device.' }), { supersedes: 'page' })
  })

  it('forgets the editor vault when the page closes, so a later save uses the primary', async () => {
    const page = paper('paper_side')
    const saveObject = vi.fn(async () => ({ path: 'paper/paper_side.toml', content: '' }))
    const deps = input({
      byId: { ...emptyById(), paper: new Map([[page.id, page]]) },
      runtimes: runtimes(sideRuntime(page, saveObject)),
    })
    rememberNativePaperEditorSession(page.id, { vaultId: 'vault_side', root: '/side' })
    renderHook(() => useNativePaperEditorEvents(deps))

    dispatch('paperClosed', { paperId: page.id })
    dispatch('paperSaved', { paperId: page.id, updatedAt: '2026-06-03T00:00:00.000Z' })
    await Promise.resolve()

    expect(saveObject).not.toHaveBeenCalled()
    expect(deps.savePaper).toHaveBeenCalled()
  })
})
