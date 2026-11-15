import { recordWithDefaults } from '../domain/newRecord'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectBreadcrumbField } from './ProjectBreadcrumbField'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import type { ProjectRecord } from '../domain/types'
import type { Ref } from 'react'

const mocks = vi.hoisted(() => ({
  openObjectReference: vi.fn(),
  renderReferenceOpenButton: vi.fn((label: string, onOpen: (mode: string) => void) => (
    <button type="button" aria-label={label} onClick={() => onOpen('same-group')}>
      Open
    </button>
  )),
}))

vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({
    renderReferenceOpenButton: mocks.renderReferenceOpenButton,
  }),
}))

vi.mock('./ReferenceField', () => ({
  ReferenceField: ({ field, value, referenceOptions, inputRef }: { field: ObjectFieldSchema; value: string; referenceOptions?: readonly string[]; inputRef?: Ref<HTMLInputElement> }) => (
    <label>
      {field.label}
      <input ref={inputRef} aria-label={field.label} readOnly value={value} />
      <span data-testid="reference-options">{referenceOptions?.join('|') ?? ''}</span>
    </label>
  ),
}))

describe('ProjectBreadcrumbField', () => {
  beforeEach(() => {
    mocks.openObjectReference.mockClear()
    mocks.renderReferenceOpenButton.mockClear()
  })

  it('hides middle ancestors and opens a segment in a new group', () => {
    const { container } = render(projectBreadcrumb({ value: 'project_concept2' }))

    expect(container.querySelector('.lucide-folder')).toBeInTheDocument()
    expect(container.querySelector('.lucide-folder-input')).toBeInTheDocument()
    expect(container.querySelector('.lucide-chevrons-up-down')).not.toBeInTheDocument()
    const navigation = screen.getByRole('navigation', { name: 'Project' })
    expect(navigation).toHaveTextContent('Company')
    expect(navigation).toHaveTextContent('Area')
    expect(navigation).toHaveTextContent('Concept 2')
    expect(screen.queryByText('Concept 1')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hidden projects: Program, Concept 1' })).toHaveTextContent('...')

    fireEvent.click(screen.getByRole('button', { name: 'Open project Concept 2' }))
    expect(mocks.openObjectReference).toHaveBeenCalledWith({ kind: 'project', id: 'project_concept2' }, 'new-group')
  })

  it('does not open sibling projects on hover', () => {
    render(projectBreadcrumb({ value: 'project_concept1' }))

    fireEvent.mouseEnter(screen.getByText('Concept 1'))

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Sibling Concept' })).not.toBeInTheDocument()
  })

  it('shows the editable field (and its unresolved error) for typed text that was never picked (KIND-3)', () => {
    render(projectBreadcrumb({ value: 'Concept 2' }))
    expect(screen.queryByRole('navigation', { name: 'Project' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Project')).toHaveValue('Concept 2')
  })

  it('falls back to normal project field behavior when the project is missing', () => {
    render(projectBreadcrumb({ value: 'project_missing' }))

    expect(screen.queryByRole('navigation', { name: 'Project' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Project')).toBeInTheDocument()
    // Options come from the read-model search (renderSchemaInput), not the loaded project records.
    expect(screen.getByTestId('reference-options')).toBeEmptyDOMElement()
  })

  it('keeps the location-line class on the empty field, so the panel\'s More actions sits beside it, not on a row above', () => {
    render(projectBreadcrumb({ value: '' }))
    expect(screen.getByLabelText('Project').closest('.project-breadcrumb-field')).toHaveClass('project-breadcrumb-field-input')
  })

  it('focuses the editable project text at the end when changing a breadcrumb', async () => {
    render(projectBreadcrumb({ value: 'project_concept2' }))

    fireEvent.click(screen.getByRole('button', { name: 'Change project' }))

    const input = screen.getByLabelText('Project') as HTMLInputElement
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(input.selectionStart).toBe(input.value.length)
    expect(input.selectionEnd).toBe(input.value.length)
  })
})

function projectBreadcrumb({ value }: { value: string }) {
  return (
    <ProjectBreadcrumbField
      objectKey="task:task_1"
      recordId="task_1"
      field={projectField}
      refKind="project"
      draftFieldName="project"
      value={value}
      dictationId="task:task_1:project"
      dictationLabel="task project"
      labelForId={(id) => projects.find((project) => project.id === id)?.name ?? id}
      projectRecords={projects}
      onOpenProject={(id, mode) => mocks.openObjectReference({ kind: 'project', id }, mode)}
    />
  )
}

const projectField: ObjectFieldSchema = {
  key: 'projectId',
  label: 'Project',
  type: 'id',
  references: 'project',
  idPrefix: 'project',
  ui: { control: 'reference', order: 10 },
}

const baseProject = {
  description: '',
  members: [],
  createdAt: '2026-06-15T00:00:00.000Z',
  updatedAt: '2026-06-15T00:00:00.000Z',
}

const projects: ProjectRecord[] = [
  recordWithDefaults('project', { ...baseProject, id: 'project_company', name: 'Company' }),
  recordWithDefaults('project', { ...baseProject, id: 'project_area', name: 'Area', parentProjectId: 'project_company' }),
  recordWithDefaults('project', { ...baseProject, id: 'project_program', name: 'Program', parentProjectId: 'project_area' }),
  recordWithDefaults('project', { ...baseProject, id: 'project_concept1', name: 'Concept 1', parentProjectId: 'project_program' }),
  recordWithDefaults('project', { ...baseProject, id: 'project_concept2', name: 'Concept 2', parentProjectId: 'project_concept1' }),
  recordWithDefaults('project', { ...baseProject, id: 'project_sibling', name: 'Sibling Concept', parentProjectId: 'project_program' }),
]
