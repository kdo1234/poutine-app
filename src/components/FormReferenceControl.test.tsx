import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { objectSchemas } from '../domain/objectSchemas'
import { FormReferenceControl } from './FormReferenceControl'

vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('../app/useObjectReferenceResolution', () => ({
  useObjectReferenceResolution: () => ({
    forKind: () => ({ labelFor: (id: string) => (id === 'task_00000001' ? 'Book the launch venue' : id), options: () => [], resolve: () => null }),
    error: '',
    pending: false,
  }),
}))

vi.mock('../app/contexts/PanelHelpersContextHooks', async () => (await import('./objectPanelMocks.testkit')).panelKitMock({ renderSchemaInput: ({ field, referenceAction }: { field: { label: string }; referenceAction?: ReactNode }) => <div><input aria-label={field.label} />{referenceAction}</div>, renderReferenceOpenButton: (label: string) => <button type="button" aria-label={label}>open</button> }))
vi.mock('../app/contexts/WorkspaceContextHooks', async () => (await import('./objectPanelMocks.testkit')).workspaceMock())
vi.mock('../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}) }))
vi.mock('../app/contexts/VaultDraftsContextHooks', async () => (await import('./objectPanelMocks.testkit')).draftsMock('note'))
vi.mock('../app/contexts/VaultSettingsContextHooks', async () => (await import('./objectPanelMocks.testkit')).vaultSettingsMock())
vi.mock('../app/contexts/RecordActionsContextHooks', async () => (await import('./objectPanelMocks.testkit')).recordActionsMock())

describe('FormReferenceControl', () => {
  it('names the open button after the field label, as the hand panels did', () => {
    const field = objectSchemas.note.fields.find((candidate) => candidate.key === 'taskId')!
    render(<FormReferenceControl kind="note" recordId="note_1" errorKey="note:note_1" field={field} value="task_00000001" error="" disabled={false} onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Open belongs to task Book the launch venue' })).toBeInTheDocument()
  })
})
