import { render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { DeviceClass } from '../app/deviceClass'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { LazyWorkspaceObjectState } from '../app/useLazyWorkspaceObject'
import { assembleSavedRecord, kindSaveFields } from '../app/orchestrators/kindSave'
import { nativePaperEditorOpenOptions } from './PaperObjectPanelModel'
import * as logger from '../services/logger'
import { vaultFormatMarkerPath } from '../domain/vaultFormat'
import { PaperObjectPanel } from './PaperObjectPanel'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  return {
    paper: { current: recordWithDefaults('paper', { id: 'paper_00000001', name: 'Notes', date: '2026-06-01', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }) },
    readFile: { current: undefined as undefined | ((path: string) => Promise<string>) },
    drafts: { current: {} as Record<string, string> },
  }
})

vi.mock(import('../app/useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: <T extends WorkspaceObject>() => ({ status: 'loaded', object: mocks.paper.current, path: '/vault/paper/paper_00000001.toml' }) as unknown as LazyWorkspaceObjectState<T>,
  usePublishLoadedWorkspaceObject(_state: LazyWorkspaceObjectState<WorkspaceObject>, _kind: ObjectKind, _publish: (kind: ObjectKind, object: WorkspaceObject) => void) {},
}))
vi.mock('../platform/platformApi', () => {
  const current = () => (mocks.readFile.current ? { readFile: mocks.readFile.current } : {})
  return { platformApi: current, corePlatformApi: current, platformCapability: () => null, platformMethod: () => null }
})
const mockLib = vi.hoisted(() => () => import('./objectPanelMocks.testkit'))
vi.mock('../app/contexts/PanelHelpersContextHooks', async () => (await mockLib()).panelKitMock())
vi.mock('../app/contexts/WorkspaceContextHooks', async () => (await mockLib()).workspaceMock())
vi.mock('../app/actions/useDeleteObjectNow', () => ({ useDeleteObjectNow: () => vi.fn() }))
vi.mock('../app/contexts/NavigationContextHooks', async () => (await mockLib()).navigationMock())
vi.mock('../app/contexts/VaultDraftsContextHooks', async () => (await mockLib()).draftsMock('paper', {
  draftField: <T,>(objectId: string, field: string, fallback: T) => (mocks.drafts.current[`${objectId}:${field}`] ?? fallback),
}))
vi.mock('../app/contexts/VaultRecordsHooks', async () => (await mockLib()).recordsMock(() => mocks.paper.current, '/vault/paper/paper_00000001.toml'))
vi.mock('../app/contexts/RecordActionsContextHooks', async () => (await mockLib()).recordActionsMock())
vi.mock('../app/contexts/ReferencesContextHooks', () => ({ useReferences: () => ({ personNamesForIds: (ids: readonly string[]) => ids }) }))
vi.mock('../app/contexts/MountedVaultRuntimesHooks', () => ({ useMountedVaultRuntimes: () => ({ runtimes: new Map([['vault_1', { path: '/vault' }]]) }) }))
vi.mock('../app/contexts/ModelConfigContextHooks', () => ({ useOptionalModelConfig: () => null }))
vi.mock('../app/contexts/VaultSettingsContextHooks', async () => (await mockLib()).vaultSettingsMock())
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('./FormFieldGrid', () => ({ FormFieldGrid: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock(import('./widgets/widgetMap'), async (importOriginal) => importOriginal())

const panel = { id: 'panel_1', type: 'paper', paperId: 'paper_00000001', vaultId: 'vault_1' } as const

function renderPanel(device: DeviceClass) {
  return render(<DeviceClassContext.Provider value={device}><PaperObjectPanel panel={panel as never} /></DeviceClassContext.Provider>)
}
const missing = () => Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }))
const layoutOffered = () => screen.queryByLabelText('Layout') !== null

describe('PaperObjectPanel Layout field', () => {
  beforeEach(() => {
    mocks.readFile.current = undefined
    mocks.drafts.current = {}
    mocks.paper.current = { ...mocks.paper.current, rows: [] }
  })

  it('Layout: offered with no rows and no sidecar on a Mac', async () => {
    mocks.readFile.current = missing
    renderPanel('mac')
    await waitFor(() => expect(layoutOffered()).toBe(true))
  })

  it('Layout: shown on iPad', async () => {
    mocks.readFile.current = missing
    renderPanel('ipad')
    await waitFor(() => expect(layoutOffered()).toBe(true))
  })

  it('Layout: hidden once a sidecar is present', async () => {
    mocks.readFile.current = () => Promise.reject(new Error('unreadable'))
    renderPanel('mac')
    await screen.findByLabelText('Paper Name')
    await waitFor(() => expect(layoutOffered()).toBe(false))
  })

  it('Layout: hidden while the sidecar read is unanswered', async () => {
    mocks.readFile.current = () => new Promise<string>(() => {})
    renderPanel('mac')
    await screen.findByLabelText('Paper Name')
    expect(layoutOffered()).toBe(false)
  })

  it('Layout: hidden with rows', async () => {
    mocks.readFile.current = missing
    mocks.paper.current = { ...mocks.paper.current, rows: [{ rowId: 'row_1', type: 'task', height: 88 } as never] }
    renderPanel('mac')
    await screen.findByLabelText('Paper Name')
    expect(layoutOffered()).toBe(false)
  })

  it.each(['ipad', 'iphone'] as const)('Layout: hidden with rows on %s too, whatever the device', async (device) => {
    mocks.readFile.current = missing
    mocks.paper.current = { ...mocks.paper.current, rows: [{ rowId: 'row_1', type: 'task', height: 88 } as never] }
    renderPanel(device)
    await screen.findByLabelText('Paper Name')
    expect(layoutOffered()).toBe(false)
  })

  it('Layout: hidden on iPhone', async () => {
    mocks.readFile.current = missing
    renderPanel('iphone')
    await screen.findByLabelText('Paper Name')
    expect(layoutOffered()).toBe(false)
  })

  it('a missing format marker stays quiet, and any other marker failure is logged without a pencil warning', async () => {
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    const pencilWarning = (view: ReturnType<typeof renderPanel>) => view.container.querySelector('.native-paper-editor-row .dock-error')
    mocks.readFile.current = (path: string) => path.endsWith(vaultFormatMarkerPath) ? missing() : missing()
    const quiet = renderPanel('ipad')
    await waitFor(() => expect(layoutOffered()).toBe(true))
    expect(logged.mock.calls.map((call) => call[0])).not.toContain('vault.format_marker_read_failed')
    expect(pencilWarning(quiet)).toBeNull()
    quiet.unmount()

    logged.mockClear()
    mocks.readFile.current = (path: string) => path.endsWith(vaultFormatMarkerPath) ? Promise.reject(new Error('unreadable marker')) : missing()
    const failed = renderPanel('ipad')
    await waitFor(() => expect(logged).toHaveBeenCalledWith('vault.format_marker_read_failed', expect.any(Error)))
    await waitFor(() => expect(layoutOffered()).toBe(true))
    expect(pencilWarning(failed)).toBeNull()
  })

  it('hiding Layout keeps its draft', () => {
    const options = nativePaperEditorOpenOptions({ id: 'paper_00000001', layout: undefined }, { layoutDraft: 'freeform', vaultId: 'vault_1', title: 'Notes', currentUserId: '' })
    expect(options.layout).toBe('freeform')
  })

  it('date edited alone is saved', () => {
    const saved = assembleSavedRecord(kindSaveFields('paper'), mocks.paper.current, new Map([['date', '2026-06-09']]), '2026-06-09T00:00:00.000Z')
    expect(saved).toMatchObject({ date: '2026-06-09', name: 'Notes' })
  })
})
