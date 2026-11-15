import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { ProjectRecord } from '../../domain/types'
import ParentProjectLocationWidget from './ParentProjectLocationWidget'

const touched = vi.hoisted(() => vi.fn())
const lastLine = vi.hoisted(() => ({ props: {} as { excludeReferenceIds?: Iterable<string>; leadingOptions?: readonly { label: string }[]; moveDisabledReason?: string } }))
const blocked = vi.hoisted(() => ({ ids: new Set<string>() }))
vi.mock('../../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}) }))
vi.mock('../../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({ draftField: (_key: string, _field: string, fallback: unknown) => fallback, shouldShowObjectFieldError: () => false, markObjectFieldTouched: touched }),
}))
vi.mock('../../app/contexts/VaultRecordsHooks', () => ({ useVaultRecords: () => ({ projectParticipantIdsFor: () => [] }) }))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('../../app/projectNameReadModel', () => ({ projectNameAvailabilityFromReadModel: () => () => 'available' }))
vi.mock('../../app/useObjectReferenceResolution', () => ({
  useObjectReferenceResolution: () => ({ blockedParentIds: () => blocked.ids, parentCheck: () => 'ok', error: '' }),
}))
vi.mock('../../app/projectBreadcrumbRecords', () => ({
  projectBreadcrumbReference: () => ({ records: [], resolver: { labelFor: (id: string) => id } }),
  projectParentOptionReason: () => '',
}))
vi.mock('../projectLocationLine', () => ({
  renderProjectLocationLine: (props: { label?: string; onValueChange?: (value: string) => void; excludeReferenceIds?: Iterable<string>; leadingOptions?: readonly { label: string }[]; moveDisabledReason?: string }) => {
    lastLine.props = props
    return <button type="button" onClick={() => props.onValueChange?.('project_up')}>{props.label}</button>
  },
}))

describe('ParentProjectLocationWidget', () => {
  it('writes the picked parent under the field key and marks it touched', () => {
    const onChange = vi.fn()
    render(<ParentProjectLocationWidget kind="project" record={{ id: 'project_1', name: 'P' } as ProjectRecord} recordId="project_1" errorKey="project:project_1"
      field={{ key: 'parentProjectId', label: 'Parent project' } as ObjectFieldSchema} fields={['parentProjectId']} value="" error="" disabled={false} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Parent project' }))
    expect(onChange).toHaveBeenCalledWith('parentProjectId', 'project_up')
    expect(touched).toHaveBeenCalledWith('project:project_1', 'parentProjectId')
  })

  const draw = (record: Partial<ProjectRecord>) => render(<ParentProjectLocationWidget kind="project" record={{ id: 'project_1', name: 'P', ...record } as ProjectRecord} recordId="project_1" errorKey="project:project_1"
    field={{ key: 'parentProjectId', label: 'Parent project' } as ObjectFieldSchema} fields={['parentProjectId']} value="" error="" disabled={false} onChange={vi.fn()}
  />)

  it('a descendant is not offered', () => {
    blocked.ids = new Set(['project_child'])
    draw({})
    expect([...(lastLine.props.excludeReferenceIds ?? [])]).toContain('project_child')
    blocked.ids = new Set()
  })

  it('Top level leads unless locked', () => {
    draw({})
    expect(lastLine.props.leadingOptions?.[0]?.label).toBe('Top level')
    draw({ id: 'project_inbox', system: true })
    expect(lastLine.props.leadingOptions).toBeUndefined()
  })

  it('locked gives a reason', () => {
    draw({})
    expect(lastLine.props.moveDisabledReason).toBe('')
    draw({ id: 'project_inbox', system: true })
    expect(lastLine.props.moveDisabledReason).not.toBe('')
  })
})
