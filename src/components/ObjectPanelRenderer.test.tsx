import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SchemaInputOptions } from './panelComposition'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { sourceRecordFixture } from '../test/recordFixtures'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'

// The form now draws every kind's reference, list and tag controls; this file tests the renderer, not them.
vi.mock('./PeopleArrayField', () => ({ PeopleArrayField: () => null }))
vi.mock('./FormReferenceControl', () => ({ FormReferenceControl: () => null }))
vi.mock('./FormReferenceListControl', () => ({ FormReferenceListControl: () => null }))
vi.mock('./FormTagsControl', () => ({ FormTagsControl: () => null }))
vi.mock('./widgets/widgetMap', () => ({ widgets: new Proxy({}, { get: () => () => null }) }))

vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({
    renderSchemaInput: ({ field, value, disabled }: SchemaInputOptions) => (
      <input aria-label={field.label} disabled={disabled} defaultValue={String(value)} />
    ),
  }),
}))

describe('ObjectPanelRenderer', () => {
  it('composes the shared object panel shell without owning app state', () => {
    render(
      <ObjectPanelRenderer
        definition={objectPanelDefinition('person')}
        record={{ id: 'person_alex', createdAt: '2026-05-20T10:00:00.000Z' }}
        title="Person panel"
        bodyClassName="panel-body-full-height-editor"
        draft={{ firstName: 'Alex' }}
        errors={{}}
        actions={<button type="button">Action</button>}
        fields={<input aria-label="First name" value="Alex" readOnly />}
        relatedSections={<section aria-label="Related tasks">Tasks</section>}
        onChange={() => undefined}
        onSave={() => undefined}
      />,
    )

    expect(screen.getByRole('region', { name: 'Person panel' })).toHaveClass('workspace-panel-card')
    expect(screen.getByRole('region', { name: 'Person panel' }).querySelector('.panel-body')).toHaveClass('panel-body-full-height-editor')
    expect(document.querySelector('.panel-kind-label')).toBeNull()
    expect(screen.getByLabelText('First name').closest('.field-wrap-row')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Related tasks' })).toBeInTheDocument()
  })

  it('shows the load or save error of a panel with its own fields (FR10: a read-only note says why)', () => {
    render(
      <ObjectPanelRenderer
        definition={objectPanelDefinition('note')}
        record={{ id: 'note_wrongid1', createdAt: '2026-05-20T10:00:00.000Z' }}
        title="Note panel"
        wrapFields={false}
        disabled
        saveError="note/note_wrongid1.md holds the id note_other1, not note_wrongid1, so it opens read-only."
        actions={null}
        fields={<div>Body</div>}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('opens read-only')
  })

  it('does not render system as editable and locks attributes on system records while leaving relationships editable', () => {
    render(
      <ObjectPanelRenderer
        definition={objectPanelDefinition('project')}
        record={{
          id: 'project_inbox',
          system: true,
          createdAt: '2026-05-20T10:00:00.000Z',
          updatedAt: '2026-05-20T10:00:00.000Z',
        }}
        title="Inbox"
        draft={{
          name: 'Inbox',
          description: 'System project',
          system: true,
        }}
        errors={{}}
        actions={<button type="button">Action</button>}
        onChange={() => undefined}
      />,
    )

    expect(screen.queryByRole('checkbox', { name: 'System' })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Description' })).toBeDisabled()
  })

  it('renders the study form from its schema, leaving out only the panelHidden fields (D4a)', () => {
    render(
      <ObjectPanelRenderer
        definition={objectPanelDefinition('study')}
        record={{ id: 'study_a1b2c3d4', createdAt: '2026-05-20T10:00:00.000Z' }}
        title="Study panel"
        draft={{ slug: 'loops', state: 'in-progress', known: false, notebook: 'Draft notes' }}
        errors={{}}
        actions={null}
        onChange={() => undefined}
      />,
    )

    expect(screen.getByLabelText('Slug')).toHaveValue('loops')
    expect(screen.getByLabelText('State')).toBeInTheDocument()
    expect(screen.getByLabelText('Known')).toBeInTheDocument()
    expect(screen.queryByLabelText('Notebook')).toBeNull()
    expect(screen.queryByLabelText('Listened unit')).toBeNull()
  })

  it('draws a notice inside the panel, above the first field', () => {
    render(
      <ObjectPanelRenderer
        definition={objectPanelDefinition('study')}
        record={{ id: 'study_a1b2c3d4', createdAt: '2026-05-20T10:00:00.000Z' }}
        title="Study panel"
        draft={{ slug: 'loops', state: 'in-progress', known: false }}
        errors={{}}
        actions={null}
        notice={<p role="status">Why the fields are off</p>}
        onChange={() => undefined}
      />,
    )

    const notice = screen.getByRole('status')
    expect(screen.getByRole('region', { name: 'Study panel' }).contains(notice)).toBe(true)
    expect(notice.compareDocumentPosition(screen.getByLabelText('Slug')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('can hide fields and put the viewer group first', () => {
    render(
      <ObjectPanelRenderer
        definition={objectPanelDefinition('source')}
        record={sourceRecordFixture({ id: 'source_1', mediaType: 'pdf' })}
        title="Source"
        draft={{ name: 'Guide', mediaType: 'pdf', uri: '', canonicalUri: '' }}
        errors={{}}
        actions={null}
        hiddenFields={['mediaType', 'uri', 'canonicalUri']}
        viewerFirst
        relatedSections={<section aria-label="Source viewer">Pages</section>}
        onChange={() => undefined}
      />,
    )
    expect(screen.queryByLabelText('Media type')).toBeNull()
    expect(screen.queryByLabelText('URI')).toBeNull()
    const viewer = screen.getByRole('region', { name: 'Source viewer' })
    const name = screen.getByLabelText('Source Name')
    expect(name).toHaveValue('Guide')
    expect(viewer.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })
})
