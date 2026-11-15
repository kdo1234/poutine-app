import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import { objectSchemas } from '../../domain/objectSchemas'
import type { TaskRecord } from '../../domain/types'
import ProjectLocationWidget from './ProjectLocationWidget'

vi.mock('../../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}) }))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('../../app/useObjectReferenceResolution', () => ({ useObjectReferenceResolution: () => ({}) }))
vi.mock('../../app/projectBreadcrumbRecords', () => ({
  projectBreadcrumbReference: () => ({ records: [], resolver: { labelFor: (id: string) => id } }),
}))
vi.mock('../projectLocationLine', () => ({
  renderProjectLocationLine: (props: { label?: string; value: string; onValueChange?: (value: string) => void }) => (
    <button type="button" onClick={() => props.onValueChange?.('project_next')}>{props.label}:{props.value}</button>
  ),
}))

const projectField = objectSchemas.task.fields.find((field) => field.key === 'projectId') as ObjectFieldSchema

function widget(onChange: (key: string, value: unknown) => void, label = projectField.label) {
  return render(
    <ProjectLocationWidget kind="task" record={{ id: 'task_1' } as TaskRecord} recordId="task_1" errorKey="task:task_1" field={{ ...projectField, label }}
      fields={['projectId']} value="project_a" error="" disabled={false} onChange={onChange} />,
  )
}

describe('ProjectLocationWidget', () => {
  it('writes through onChange under the field key', () => {
    const onChange = vi.fn()
    widget(onChange)
    fireEvent.click(screen.getByRole('button'))
    expect(onChange).toHaveBeenCalledWith('projectId', 'project_next')
  })

  it('shows the label it is given', () => {
    widget(() => undefined, 'Where it lives')
    expect(screen.getByRole('button').textContent).toBe('Where it lives:project_a')
  })
})
