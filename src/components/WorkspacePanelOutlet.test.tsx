import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { WorkspacePanel } from '../app/types'

/** A panel with local UI state (like the note panel's linked-objects rail or view mode). */
function StatefulPanel({ panel }: { panel: { id: string } }) {
  const [open, setOpen] = useState(false)
  if (panel.id.endsWith('note_boom')) throw new Error('panel exploded raw')
  return (
    <button type="button" onClick={() => setOpen(true)}>
      {panel.id}: {open ? 'open' : 'closed'}
    </button>
  )
}

vi.mock('../app/kindPanels.generated', () => ({
  objectKindPanelComponent: () => StatefulPanel,
}))

import { WorkspaceErrorBoundary } from './WorkspaceErrorBoundary'
import { WorkspacePanelOutlet, type WorkspacePanelOutletDeps } from './WorkspacePanelOutlet'

const deps = {} as WorkspacePanelOutletDeps
const notePanel = (noteId: string): WorkspacePanel => ({ id: `note:${noteId}`, vaultId: 'vault_test', type: 'note', noteId })

describe('WorkspacePanelOutlet (APP-2)', () => {
  it('gives each object panel its own component state when a tab group switches between two objects of one kind', () => {
    const { rerender } = render(<WorkspacePanelOutlet panel={notePanel('note_a')} deps={deps} />)
    fireEvent.click(screen.getByRole('button', { name: 'note:note_a: closed' }))
    expect(screen.getByRole('button', { name: 'note:note_a: open' })).toBeInTheDocument()

    rerender(<WorkspacePanelOutlet panel={notePanel('note_b')} deps={deps} />)

    expect(screen.getByRole('button', { name: 'note:note_b: closed' })).toBeInTheDocument()
  })

  it('a throwing panel shows the runtime-error notice and leaves the other tab working', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    function Tabs() {
      const [id, setId] = useState('note_ok')
      return (
        <WorkspaceErrorBoundary region="workspace-panels" onReloadIndex={() => undefined}>
          <button type="button" onClick={() => setId('note_ok')}>Notes</button>
          <button type="button" onClick={() => setId('note_boom')}>Broken</button>
          <WorkspacePanelOutlet panel={notePanel(id)} deps={deps} />
        </WorkspaceErrorBoundary>
      )
    }

    render(<Tabs />)
    expect(screen.getByRole('button', { name: 'note:note_ok: closed' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Broken' }))

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Something went wrong. Poutine saved the details in its diagnostics log.')
    expect(alert).not.toHaveTextContent('panel exploded raw')
    expect(screen.queryByRole('button', { name: 'Reload index' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Notes' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Broken' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Notes' }))
    fireEvent.click(screen.getByRole('button', { name: 'note:note_ok: closed' }))
    expect(screen.getByRole('button', { name: 'note:note_ok: open' })).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})
