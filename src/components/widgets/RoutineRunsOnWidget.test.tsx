import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { RoutineRecord } from '../../domain/types'
import RoutineRunsOnWidget from './RoutineRunsOnWidget'

const choice = vi.hoisted(() => ({ value: { editable: false } as Record<string, unknown>, field: vi.fn() }))
vi.mock('../../app/contexts/VaultDraftsContextHooks', () => ({ useVaultDrafts: () => ({ draftField: (_id: string, _key: string, fallback: unknown) => fallback }) }))
vi.mock('../../app/useRoutineDeviceDirectory', () => ({ useRoutineDeviceDirectory: () => [] }))
vi.mock('../../app/routinePanelModel', () => ({
  routineRunsOnChoice: () => choice.value,
  routineRunsOnSelectField: (ids: string[]) => { choice.field(ids); return { key: 'runsOnDeviceId' } },
}))
vi.mock('../SchemaFieldInput', () => ({
  SchemaFieldInput: (props: { enumOptionLabel: (id: string) => string }) => <span data-testid="input">{props.enumOptionLabel('')}|{props.enumOptionLabel('mac_1')}</span>,
}))

const renderWidget = (error = '') => render(<RoutineRunsOnWidget kind="routine" record={{ id: 'routine_a', runsOnDeviceId: '' } as RoutineRecord} recordId="routine_a"
  errorKey="routine:routine_a" field={{ key: 'runsOnDeviceId' } as ObjectFieldSchema} fields={['runsOnDeviceId']} value="" error={error} disabled={false} onChange={() => undefined} />)

describe('RoutineRunsOnWidget', () => {
  beforeEach(() => choice.field.mockClear())

  it('not editable draws nothing', () => {
    choice.value = { editable: false }
    expect(renderWidget().container.innerHTML).toBe('')
  })

  it('an empty value offers Choose a device', () => {
    choice.value = { editable: true, value: '', options: [{ id: 'mac_1', name: 'Studio' }], warning: '' }
    renderWidget()
    expect(choice.field).toHaveBeenCalledWith(['', 'mac_1'])
    expect(screen.getByTestId('input').textContent).toBe('Choose a device…|Studio')
  })

  it('shows the warning', () => {
    choice.value = { editable: true, value: 'mac_1', options: [{ id: 'mac_1', name: 'Studio' }], warning: 'Studio is offline.' }
    renderWidget('field error')
    expect(screen.getByText('Studio is offline.')).toBeInTheDocument()
    expect(screen.queryByText('field error')).toBeNull()
  })
})
