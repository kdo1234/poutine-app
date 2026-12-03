import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SchemaInputOptions } from './panelComposition'
import type { RoutineRecord } from '../domain/types'
import type { DeviceClass } from '../app/deviceClass'
import { objectSchemas } from '../domain/objectSchemas'
import { assembleSavedRecord, kindSaveFields } from '../app/orchestrators/kindSave'
import { RoutineObjectPanel } from './RoutineObjectPanel'

const mocks = await vi.hoisted(async () => {
  const { recordWithDefaults } = await import('../domain/newRecord')
  const routine = recordWithDefaults('routine', {
    id: 'routine_00000001', name: 'Morning', cron: '0 5 * * *', enabled: true, actionType: 'prompt', prompt: 'Summarize.',
    runsOnDeviceId: '', writeApproval: 'queue', missedRun: 'run', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
    pinned: false, archived: false,
  })
  return { routine, device: { current: 'mac' as DeviceClass }, patch: vi.fn(), drafts: new Map<string, unknown>() }
})

vi.mock(import('../app/deviceClass'), async (importOriginal) => ({ ...(await importOriginal()), getDeviceClass: () => mocks.device.current }))
vi.mock('../app/deviceClassContext', () => ({ useDeviceClass: () => mocks.device.current }))
vi.mock('./useSchemaObjectPanel', () => ({
  useSchemaObjectPanel: () => ({
    record: mocks.routine, persisted: true, mutationReady: true, lazyLoadError: '',
    fieldError: (_key: string, error: string) => error, saveError: () => '', patchFieldDraft: mocks.patch,
    panelChrome: {}, headerActions: () => null,
  }),
}))
vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({
    renderRelatedSection: () => null,
    renderSchemaInput: ({ field, value, onChange }: SchemaInputOptions) => field.ui.control === 'select'
      ? (
        <select aria-label={field.label} value={String(value)} onChange={(event) => onChange(event.target.value)}>
          {(field.enumValues ?? []).map((id) => <option key={id} value={id}>{field.ui.optionLabels?.[id] ?? id}</option>)}
        </select>
      )
      : <input aria-label={field.label} value={String(value)} onChange={(event) => onChange(event.target.value)} />,
  }),
}))
vi.mock('../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({
    draftField: <T,>(_id: string, field: string, fallback: T) => (mocks.drafts.has(field) ? mocks.drafts.get(field) : fallback) as T,
    editorStates: { routine: () => ({ dirty: false, valid: true }) },
  }),
}))
vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({ useVaultSettings: () => ({ vaultPath: '/vault' }) }))
vi.mock('../app/contexts/MountedVaultRuntimesHooks', () => ({ useMountedVaultRuntimes: () => ({ primaryVaultId: 'v', runtimes: new Map() }) }))
vi.mock('../app/contexts/VaultRecordsHooks', () => ({ useVaultRecords: () => ({ byId: { routine: new Map() } }) }))
vi.mock('../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({ openReportComparePanel: vi.fn() }) }))
vi.mock('../app/contexts/WorkspaceContextHooks', () => ({ useWorkspace: () => ({ objectRepository: { getObject: vi.fn() } }) }))
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => undefined }))
vi.mock('../app/useRoutineRunBodies', () => ({ useRoutineRunBodies: () => new Map() }))
vi.mock('../app/useRoutineDeviceDirectory', () => ({ useRoutineDeviceDirectory: () => null }))
vi.mock('../app/useProviderKeyStatus', () => ({ useProviderKeyStatus: () => null }))
vi.mock('../app/routineReadModel', () => ({ loadRoutineRunHistory: () => ({ rows: [], loading: false }) }))
vi.mock('./widgets/RoutineModelWidget', () => ({ default: () => <div data-testid="model-widget" /> }))
vi.mock('./widgets/RoutineRunsOnWidget', () => ({ default: () => null }))

const panel = { id: 'p1', type: 'routine', routineId: 'routine_00000001' } as never

beforeEach(() => { mocks.device.current = 'mac'; mocks.patch.mockReset(); mocks.drafts.clear() })

describe('RoutineObjectPanel form from TOML', () => {
  it('desktop draws Writes and If the device that runs it was asleep with their option text', () => {
    render(<RoutineObjectPanel panel={panel} />)
    const writes = screen.getByLabelText('Writes') as HTMLSelectElement
    expect([...writes.options].map((option) => option.text)).toEqual(['Ask (scheduled runs wait until 8:00 AM)', 'Allow', 'Deny'])
    const asleep = screen.getByLabelText('If the device that runs it was asleep') as HTMLSelectElement
    expect([...asleep.options].map((option) => option.text)).toEqual(['Run once when it wakes', 'Skip the missed run'])
  })

  it('editing Writes alone saves it', () => {
    render(<RoutineObjectPanel panel={panel} />)
    fireEvent.change(screen.getByLabelText('Writes'), { target: { value: 'deny' } })
    expect(mocks.patch).toHaveBeenCalledWith('writeApproval', 'deny')
    const saved = assembleSavedRecord<'routine'>(kindSaveFields('routine'), mocks.routine as RoutineRecord, new Map([['writeApproval', 'deny']]), '2026-06-02T00:00:00.000Z')
    expect(saved.writeApproval).toBe('deny')
    expect({ ...saved, writeApproval: 'queue' }).toMatchObject({ name: 'Morning', cron: '0 5 * * *', missedRun: 'run' })
  })

  it('iPhone draws no input', () => {
    mocks.device.current = 'iphone'
    render(<RoutineObjectPanel panel={panel} />)
    for (const role of ['textbox', 'combobox', 'checkbox']) expect(screen.queryAllByRole(role)).toEqual([])
    expect(screen.getByText('Ask (scheduled runs wait until 8:00 AM)')).toBeTruthy()
  })

  it('the model widget\'s three fields are hidden from the plain form', () => {
    render(<RoutineObjectPanel panel={panel} />)
    expect(screen.getByTestId('model-widget')).toBeTruthy()
    for (const key of ['model', 'modelBaseUrl']) {
      const field = objectSchemas.routine.fields.find((candidate) => candidate.key === key)
      expect(field?.ui.panelHidden).toBe(true)
      expect(screen.queryByLabelText(field?.label ?? key)).toBeNull()
    }
    expect(screen.queryByLabelText('Model provider')).toBeNull()
  })

  it('Run on Mac now writes runRequestedAt as a draft', () => {
    render(<RoutineObjectPanel panel={panel} />)
    const field = objectSchemas.routine.fields.find((candidate) => candidate.key === 'runRequestedAt')
    expect(field?.ui.panelHidden).toBe(true)
    expect(kindSaveFields('routine').map((spec) => spec.key)).toContain('runRequestedAt')
  })
})
