import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SchemaInputOptions } from './panelComposition'
import { objectSchemas, type ObjectFieldSchema } from '../domain/objectSchemas'
import type { ObjectKind, TaskRecord } from '../domain/types'
import { ObjectFormFields, type ObjectFormFieldsProps } from './ObjectFormFields'

// The default controls are stubbed by name so each test sees which one a field gets and what it was given.
vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({
    renderSchemaInput: ({ field, value, disabled, enumOptionLabel }: SchemaInputOptions) => (
      <div><input aria-label={field.label} disabled={disabled} defaultValue={String(value)} /><output data-testid={`option-${field.key}`}>{field.ui.control === 'select' ? (enumOptionLabel ?? ((option: string) => option))('new') : ''}</output></div>
    ),
  }),
}))
vi.mock('./PeopleArrayField', () => ({ PeopleArrayField: ({ field }: { field?: ObjectFieldSchema }) => <div data-testid="people">{field?.key}</div> }))
vi.mock('./FormReferenceControl', () => ({ FormReferenceControl: ({ field }: { field: ObjectFieldSchema }) => <div data-testid="reference">{field.key}</div> }))
vi.mock('./FormReferenceListControl', () => ({ FormReferenceListControl: ({ field }: { field: ObjectFieldSchema }) => <div data-testid="reference-list">{field.key}</div> }))
vi.mock('./FormTagsControl', () => ({ FormTagsControl: ({ field }: { field: ObjectFieldSchema }) => <div data-testid="tags">{field.key}</div> }))

const restore: Array<() => void> = []
afterEach(() => { while (restore.length) restore.pop()?.() })

function setUi(kind: ObjectKind, key: string, patch: Partial<ObjectFieldSchema['ui']>) {
  const field = objectSchemas[kind].fields.find((candidate) => candidate.key === key)
  if (!field) throw new Error(`no field ${key}`)
  const before = field.ui
  field.ui = { ...field.ui, ...patch }
  restore.push(() => { field.ui = before })
}

function form(props: Partial<ObjectFormFieldsProps> = {}) {
  return render(<ObjectFormFields kind="task" record={{ id: 'task_1' } as TaskRecord} draft={{ name: 'N', status: 'new' }} disabled={false} onChange={() => {}} {...props} />)
}

describe('ObjectFormFields', () => {
  it('panelLabel shows, label stays', () => {
    setUi('task', 'name', { panelLabel: 'Title here' })
    form()
    expect(screen.getByLabelText('Title here')).toBeTruthy()
    expect(screen.queryByLabelText('Name')).toBeNull()
    expect(objectSchemas.task.fields.find((field) => field.key === 'name')?.label).toBe('Name')
  })

  it('optionLabels show in a select', () => {
    setUi('task', 'status', { optionLabels: { new: 'Brand new' } })
    form()
    expect(screen.getByTestId('option-status').textContent).toBe('Brand new')
  })

  it('readOnly is disabled', () => {
    setUi('task', 'name', { readOnly: true })
    form()
    expect((screen.getByLabelText('Name') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('Status') as HTMLInputElement).disabled).toBe(false)
  })

  it('readOnlyFields is disabled', () => {
    form({ readOnlyFields: ['name'] })
    expect((screen.getByLabelText('Name') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('Status') as HTMLInputElement).disabled).toBe(false)
  })

  it('a tag field draws the tag control', () => {
    form()
    expect(screen.getByTestId('tags').textContent).toBe('tags')
  })

  it('a person list draws PeopleArrayField with the field', () => {
    form()
    expect(screen.getByTestId('people').textContent).toBe('assignees')
  })

  it('a non-person list draws the reference list control, a reference its own', () => {
    for (const key of ['assigneeTeams', 'projectId', 'parentTaskId']) setUi('task', key, { widget: undefined, widgetFields: undefined })
    form({ draft: { name: 'N', status: 'new', transcriptId: 'transcript_1' } })
    expect(screen.getByTestId('reference-list').textContent).toBe('assigneeTeams')
    expect(screen.getAllByTestId('reference').map((node) => node.textContent)).toEqual(['projectId', 'parentTaskId', 'transcriptId'])
  })
})
