import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AutosaveStatus, ObjectActionBar, ObjectDetailPanel, ObjectMetadataLine, PhoneActionOverflow } from './ObjectDetailPanel'
import { DeviceClassContext } from '../app/deviceClassContext'
import { closePanelActionOverflows } from '../app/panelActionOverflowEvents'
import { objectUiDefinition } from '../domain/objectPanelDefinitions'
import { ReadModelProvider } from '../app/readModel/ReadModelContext'
import { testProviderTransport } from '../test/readModelTestClient'
import { CurrentPanelIdProvider, MenuActionRegistryProvider } from '../menu/menuActionRegistry'
import { createMenuActionRegistry } from '../menu/menuActionRegistryModel'
import { menuRegistryYaml } from '../menu/menuRegistryYaml.testkit'

describe('ObjectActionBar copy link vault', () => {
  it.each([
    ['a panel of another mounted vault', 'vault_other', 'poutine://object/task_12345678?vault=vault_other'],
    ['a primary-vault panel', undefined, 'poutine://object/task_12345678?vault=vault_primary'],
  ])('copies the link of %s with that panel\'s vault', async (_name, panelVault, expected) => {
    const user = userEvent.setup()
    const writeText = vi.fn(async () => undefined)
    const clipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      render(
        <ReadModelProvider primaryVaultId="vault_primary" transport={testProviderTransport({})}>
          <CurrentPanelIdProvider panelId="note:one" vaultId={panelVault}>
            <ObjectActionBar kind="task" workspaceReady saved record={{ id: 'task_12345678' }} objectId={{ label: 'Task', value: 'task_12345678', title: 'N' }} />
          </CurrentPanelIdProvider>
        </ReadModelProvider>,
      )
      await user.click(screen.getByRole('button', { name: 'More actions' }))
      await user.click(screen.getByRole('menuitem', { name: /Copy link/ }))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected))
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
    }
  })
})

describe('ObjectMetadataLine', () => {
  it('renders created and updated timestamps with current compatibility classes', () => {
    render(<ObjectMetadataLine record={{ createdAt: '2026-05-01T12:00:00.000Z', updatedAt: '2026-05-02T12:00:00.000Z' }} />)

    const meta = screen.getByLabelText(/Created .* Updated /)
    expect(meta).toHaveClass('object-time-meta')
    expect(meta.querySelectorAll('time')).toHaveLength(2)
  })
})

describe('AutosaveStatus', () => {
  it('surfaces a changed saved base separately from ordinary unsaved changes', () => {
    render(<AutosaveStatus state={{ dirty: true, valid: true, dirtyDraftBaseChanged: true }} saved />)

    expect(screen.getByText('Saved object changed')).toHaveClass('autosave-status-dirty')
  })
})

describe('ObjectActionBar', () => {
  const canonicalActionLabels = objectUiDefinition('task').actions.map((action) => (
    action.id === 'pin' ? 'Pin' : action.label
  ))

  it('renders shared object actions in the standard overflow order', async () => {
    const user = userEvent.setup()
    const onRaw = vi.fn(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })
    render(
      <ObjectActionBar
        kind="task"
        workspaceReady
        saved
        pinned={false}
        onTogglePinned={() => undefined}
        objectId={{ label: 'Task', value: 'task_12345678', title: 'Call Maya' }}
        history={{ id: 'task_edit_history', title: 'Call Maya', filePath: 'task/task_edit_history.toml' }}
        raw={{ onClick: onRaw }}
        onSnoozeTomorrow={() => undefined}
        onClone={() => undefined}
        onDelete={() => undefined}
      />,
    )

    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['More actions'])
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual(canonicalActionLabels)
    await user.click(screen.getByRole('menuitem', { name: 'Raw file' }))
    expect(onRaw).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('a saved person has an enabled Delete in the overflow menu, and no row has a description (FR79, FR82)', async () => {
    const user = userEvent.setup()
    render(
      <ObjectActionBar
        kind="person"
        workspaceReady
        saved
        objectId={{ label: 'Person', value: 'person_alex', title: 'Alex' }}
        onDelete={() => undefined}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const remove = screen.getByRole('menuitem', { name: 'Delete' })
    expect(remove).toBeEnabled()
    expect(remove).not.toHaveAttribute('aria-describedby')
    expect(screen.getByRole('menuitem', { name: 'Copy ID' })).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByRole('menuitem', { name: 'Clone' })).not.toBeInTheDocument()
  })

  const OBJECT_KINDS = ['task', 'person', 'project', 'note', 'transcript', 'paper', 'source'] as const

  it('renders the shared overflow baseline plus task-specific actions', async () => {
    const user = userEvent.setup()
    const orders: Record<string, string[]> = {}
    for (const kind of OBJECT_KINDS) {
      const { unmount } = render(<ObjectActionBar kind={kind} workspaceReady saved />)
      await user.click(screen.getByRole('button', { name: 'More actions' }))
      const labels = screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label') ?? '')
      unmount()
      orders[kind] = labels
    }

    expect(orders.task).toEqual(canonicalActionLabels)
    const commonLabels = objectUiDefinition('person').actions.map((action) => (
      action.id === 'pin' ? 'Pin'
        : action.id === 'id' ? 'Copy ID'
          : action.label
    ))
    // Clone shows only on tasks and notes: the note's bar is the common one with Clone before Raw file.
    expect(orders.note).toEqual(commonLabels.flatMap((label) => (label === 'Raw file' ? ['Clone', label] : [label])))
    for (const kind of OBJECT_KINDS.filter((item) => item !== 'task' && item !== 'note')) expect(orders[kind]).toEqual(commonLabels)
  })

  it('runs task snooze from the task overflow menu', async () => {
    const user = userEvent.setup()
    const onSnoozeTomorrow = vi.fn()
    render(<ObjectActionBar kind="task" workspaceReady saved objectId={{ label: 'Task', value: 'task_snooze', title: 'Follow up' }} onSnoozeTomorrow={onSnoozeTomorrow} />)

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Snooze' }))

    expect(onSnoozeTomorrow).toHaveBeenCalledTimes(1)
  })

  it('runs a kind command declared in object-actions.yaml from the header menu (report Copy to note, UI-3)', async () => {
    const user = userEvent.setup()
    const onCopyToNote = vi.fn()
    const objectId = { label: 'Report', value: 'report_1', title: 'Weekly' }
    const { unmount } = render(<ObjectActionBar kind="report" workspaceReady saved objectId={objectId} commands={{ copyToNote: { onClick: onCopyToNote } }} />)

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const labels = screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))
    // In the report's descriptor actionBar order: after Undo field change, before History.
    expect(labels.slice(labels.indexOf('Undo field change'), labels.indexOf('History') + 1)).toEqual(['Undo field change', 'Copy to note', 'History'])
    await user.click(screen.getByRole('menuitem', { name: 'Copy to note' }))
    expect(onCopyToNote).toHaveBeenCalledTimes(1)
    unmount()

    // Unavailable (an empty report body) or workspace not ready: shown disabled, never run.
    const { unmount: unmountUnavailable } = render(<ObjectActionBar kind="report" workspaceReady saved objectId={objectId} commands={{ copyToNote: { available: false, onClick: onCopyToNote } }} />)
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menuitem', { name: 'Copy to note' })).toBeDisabled()
    unmountUnavailable()
    // (Another report id: the overflow's open state persists per object.)
    const { unmount: unmountNotReady } = render(<ObjectActionBar kind="report" workspaceReady={false} saved objectId={{ ...objectId, value: 'report_2' }} commands={{ copyToNote: { onClick: onCopyToNote } }} />)
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menuitem', { name: 'Copy to note' })).toBeDisabled()
    unmountNotReady()

    // Other kinds don't list it; a kind command without a handler renders nothing.
    render(<ObjectActionBar kind="note" workspaceReady saved objectId={{ label: 'Note', value: 'note_1', title: 'N' }} commands={{ copyToNote: { onClick: onCopyToNote } }} />)
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.queryByRole('menuitem', { name: 'Copy to note' })).not.toBeInTheDocument()
  })

  it('shows unavailable actions as disabled menu items rather than hiding them', async () => {
    const user = userEvent.setup()
    // No ID/history/clone/delete handlers supplied: items still render, disabled.
    render(<ObjectActionBar kind="person" workspaceReady saved />)

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menuitem', { name: 'Copy ID' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Undo field change' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'History' })).toBeDisabled()
    expect(screen.queryByRole('menuitem', { name: 'Clone' })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Raw file' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeDisabled()
  })

  it('enables object edit-history actions when handlers are available', async () => {
    const user = userEvent.setup()
    const onUndoField = vi.fn()
    render(
      <ObjectActionBar
        kind="task"
        workspaceReady
        saved
        history={{ id: 'task_edit_history', title: 'Call Maya', filePath: 'task/task_edit_history.toml' }}
        editHistory={{
          canUndoField: true,
          onUndoField,
        }}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Undo field change' }))

    expect(onUndoField).toHaveBeenCalledTimes(1)
  })

  it('offers dirty-base resolution actions when a saved object changed under a dirty draft', async () => {
    const user = userEvent.setup()
    const onDiscardDraftAndReloadSavedObject = vi.fn()
    const onSaveDraftOverLatestBase = vi.fn()
    render(
      <ObjectActionBar
        kind="task"
        workspaceReady
        saved
        state={{ dirty: true, valid: true, dirtyDraftBaseChanged: true }}
        onDiscardDraftAndReloadSavedObject={onDiscardDraftAndReloadSavedObject}
        onSaveDraftOverLatestBase={onSaveDraftOverLatestBase}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Discard Changes' }))
    expect(onDiscardDraftAndReloadSavedObject).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Save Draft Over Latest Base' }))
    expect(onSaveDraftOverLatestBase).toHaveBeenCalledTimes(1)
  })

  it('every overflow row is a registry id and carries the registry label (M1 surface gate)', async () => {
    const user = userEvent.setup()
    const registry = createMenuActionRegistry()
    registry.register('rename', () => ({ run: () => undefined }))
    const yaml = menuRegistryYaml()
    render(
      <MenuActionRegistryProvider registry={registry}>
        <CurrentPanelIdProvider panelId="note:one">
          <ObjectActionBar
            kind="note"
            workspaceReady
            saved
            state={{ dirty: true, valid: true, dirtyDraftBaseChanged: true }}
            objectId={{ label: 'Note', value: 'note_12345678', title: 'N' }}
            onDiscardDraftAndReloadSavedObject={() => undefined}
            onSaveDraftOverLatestBase={() => undefined}
            extraActions={[{ id: 'note-extract-flashcards', label: yaml.labelFor('note-extract-flashcards') ?? '', icon: null, systemImage: 'rectangle.stack', onClick: () => undefined }]}
          />
        </CurrentPanelIdProvider>
      </MenuActionRegistryProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const rows = screen.getAllByRole('menuitem').map((item) => ({ id: item.getAttribute('data-action-id') ?? '', label: item.getAttribute('aria-label') ?? '' }))
    expect(rows.map((row) => row.id)).toEqual(expect.arrayContaining(['rename', 'note-extract-flashcards', 'discardDraftAndReload', 'saveDraftOverLatestBase']))
    for (const row of rows) expect({ id: row.id, known: yaml.labelsFor(row.id).includes(row.label) }).toEqual({ id: row.id, known: true })
    for (const id of yaml.surfaceIds('objectOverflow')) expect(rows.map((row) => row.id)).toContain(id)
  })

  it('always shows Pin and never disables it, even without a handler or save', async () => {
    const user = userEvent.setup()
    render(<ObjectActionBar kind="paper" workspaceReady={false} saved={false} />)

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menuitem', { name: 'Pin' })).toBeEnabled()
  })

  it('does not render Close tab as duplicate in-panel web chrome', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onTogglePinned = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar kind="task" workspaceReady saved onClose={onClose} onTogglePinned={onTogglePinned} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.queryByRole('menuitem', { name: 'Close Tab' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Close Tab' })).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(onTogglePinned).not.toHaveBeenCalled()
  })

  it('shows non-duplicate object metadata at the bottom of the iPhone overflow menu', async () => {
    const user = userEvent.setup()
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar
          kind="task"
          workspaceReady
          saved
          record={{
            createdAt: '2026-05-01T12:00:00.000Z',
            updatedAt: '2026-05-02T12:00:00.000Z',
          }}
        />
      </DeviceClassContext.Provider>,
    )

    await user.click(screen.getByRole('button', { name: 'More actions' }))

    expect(screen.queryByText('Type')).not.toBeInTheDocument()
    expect(screen.getAllByText('Task')).toHaveLength(1)
    expect(screen.getByText('Updated')).toBeInTheDocument()
    expect(screen.getByText('Created')).toBeInTheDocument()
    expect(screen.getByRole('menu').lastElementChild).toHaveClass('phone-overflow-metadata')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(0)).toHaveTextContent('Updated')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(1)).toHaveTextContent('Created')
    expect(
      Array.from(document.querySelectorAll('.phone-overflow-metadata-row').item(0)?.children ?? []).map((child) => child.className),
    ).toEqual(['phone-overflow-metadata-label', 'phone-overflow-metadata-value'])
  })

  it('shows object type and timestamps at the bottom of the Mac/iPad overflow menu', async () => {
    const user = userEvent.setup()
    render(
      <DeviceClassContext.Provider value="ipad">
        <ObjectActionBar
          kind="paper"
          workspaceReady
          saved
          record={{
            createdAt: '2026-05-01T12:00:00.000Z',
            updatedAt: '2026-05-02T12:00:00.000Z',
          }}
        />
      </DeviceClassContext.Provider>,
    )

    await user.click(screen.getByRole('button', { name: 'More actions' }))

    expect(document.querySelector('.phone-overflow-metadata-title')).toHaveTextContent('Paper')
    expect(screen.getByText('Updated')).toBeInTheDocument()
    expect(screen.getByText('Created')).toBeInTheDocument()
    expect(screen.getByRole('menu').lastElementChild).toHaveClass('phone-overflow-metadata')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(0)).toHaveTextContent('Updated')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(1)).toHaveTextContent('Created')
  })

  it('keeps a person action menu open when the saved record refreshes', async () => {
    const user = userEvent.setup()
    const { rerender } = render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar
          key="before-save"
          kind="person"
          workspaceReady
          saved
          record={{ id: 'person_12345678', createdAt: '2026-05-01T12:00:00.000Z', updatedAt: '2026-05-01T12:00:00.000Z' }}
          objectId={{ label: 'Person', value: 'person_12345678', title: 'Alex' }}
        />
      </DeviceClassContext.Provider>,
    )

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()

    rerender(
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar
          key="after-save"
          kind="person"
          workspaceReady
          saved
          record={{ id: 'person_12345678', createdAt: '2026-05-01T12:00:00.000Z', updatedAt: '2026-05-01T12:00:10.000Z' }}
          objectId={{ label: 'Person', value: 'person_12345678', title: 'Alex' }}
        />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getByText('Updated')).toBeInTheDocument()
  })

  it('closes a persisted action menu when workspace panel navigation changes', async () => {
    const user = userEvent.setup()
    const renderActionBar = () => (
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar
          kind="person"
          workspaceReady
          saved
          record={{ id: 'person_navigation', createdAt: '2026-05-01T12:00:00.000Z', updatedAt: '2026-05-01T12:00:00.000Z' }}
          objectId={{ label: 'Person', value: 'person_navigation', title: 'Alex' }}
        />
      </DeviceClassContext.Provider>
    )
    const { unmount } = render(renderActionBar())

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()

    closePanelActionOverflows()
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    unmount()
    render(renderActionBar())
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('centralizes disabled delete reasons and callbacks', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    const onChat = vi.fn()
    render(
      <ObjectActionBar
        kind="note"
        workspaceReady
        saved={false}
        onDelete={onDelete}
        onChat={onChat}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const deleteButton = screen.getByRole('menuitem', { name: 'Delete' })
    expect(deleteButton).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Chat' })).toBeDisabled()

    await user.click(deleteButton)
    expect(onDelete).not.toHaveBeenCalled()
    expect(onChat).not.toHaveBeenCalled()
  })
})

describe('ObjectDetailPanel', () => {
  it('puts desktop actions in the shared header row and keeps metadata out of it', () => {
    render(
      <ObjectDetailPanel
        title="Task panel"
        kindLabel="Task"
        metadata={<ObjectMetadataLine record={{ createdAt: '2026-05-01T12:00:00.000Z' }} />}
        actions={<button type="button">Action</button>}
      >
        <p>Body</p>
      </ObjectDetailPanel>,
    )

    const panel = screen.getByRole('region', { name: 'Task panel' })
    expect(panel).toHaveClass('workspace-panel-card')
    expect(panel).not.toHaveClass('workspace-panel-card-no-header')
    expect(panel.querySelector('.panel-title-row')).toBeNull()
    expect(panel.querySelector('.panel-overflow-anchor')).toBeNull()
    const header = panel.querySelector('.shared-panel-header')
    expect(header).toBeInTheDocument()
    expect(header).toContainElement(screen.getByRole('button', { name: 'Action' }))
    expect(screen.queryByText('Task · Task panel')).not.toBeInTheDocument()
    expect(panel.querySelector('.panel-kind-label')).toBeNull()
    expect(panel.querySelector('.object-time-meta')).toBeNull()
    expect(panel.querySelector('.panel-body')).toHaveClass('panel-body-scroll', 'screen-scroll', 'screen-scroll-scroll')
    expect(panel.querySelector('.panel-body')).toHaveTextContent('Body')
  })

  it('keeps a panel with no find bar and no actions headerless', () => {
    render(
      <ObjectDetailPanel title="Empty chrome">
        <p>Body</p>
      </ObjectDetailPanel>,
    )

    const panel = screen.getByRole('region', { name: 'Empty chrome' })
    expect(panel).toHaveClass('workspace-panel-card', 'workspace-panel-card-no-header')
    expect(panel.querySelector('.shared-panel-header')).toBeNull()
    expect(panel.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(panel.querySelector('.panel-title-row')).toBeNull()
  })

  it('puts a visible find bar in the shared header row', () => {
    render(
      <ObjectDetailPanel title="Searchable panel" findBar={<input aria-label="Find" />}>
        <p>Body</p>
      </ObjectDetailPanel>,
    )

    const panel = screen.getByRole('region', { name: 'Searchable panel' })
    expect(panel).not.toHaveClass('workspace-panel-card-no-header')
    const header = panel.querySelector('.shared-panel-header')
    expect(header).toBeInTheDocument()
    expect(header).toContainElement(screen.getByRole('textbox', { name: 'Find' }))
    expect(panel.querySelector('.panel-overflow-anchor')).toBeNull()
  })

  it('applies explicit panel body layout roles', () => {
    render(
      <ObjectDetailPanel title="List panel" bodyRole="list">
        <p>Body</p>
      </ObjectDetailPanel>,
    )

    expect(screen.getByRole('region', { name: 'List panel' }).querySelector('.panel-body')).toHaveClass('panel-body-list', 'screen-scroll', 'screen-scroll-list')
  })

  it('renders expand overflow actions for panels without their own action menu', () => {
    render(
      <ObjectDetailPanel title="Raw panel" expandAction={<button type="button" aria-label="More actions">...</button>}>
        <p>Body</p>
      </ObjectDetailPanel>,
    )

    const panel = screen.getByRole('region', { name: 'Raw panel' })
    expect(panel.querySelector('.panel-overflow-anchor')).toBeNull()
    const header = panel.querySelector('.shared-panel-header')
    expect(header).toContainElement(screen.getByRole('button', { name: 'More actions' }))
  })

  it('uses the shared phone title row instead of a floating anchor', () => {
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectDetailPanel title="Task panel" kindLabel="Task" actions={<button type="button">Action</button>}>
          <p>Body</p>
        </ObjectDetailPanel>
      </DeviceClassContext.Provider>,
    )

    const panel = screen.getByRole('region', { name: 'Task panel' })
    expect(panel).not.toHaveClass('workspace-panel-card-no-header')
    const row = panel.querySelector('.phone-title-row')
    expect(row).toHaveTextContent('Task · Task panel')
    expect(row).toContainElement(screen.getByRole('button', { name: 'Action' }))
    expect(panel.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(panel.querySelector('.shared-panel-header')).toBeNull()
  })
})

describe('PhoneActionOverflow (the panel More actions menu)', () => {
  it('closes on Escape and returns focus to its button', async () => {
    const user = userEvent.setup()
    render(<PhoneActionOverflow><button type="button" role="menuitem">Clone</button></PhoneActionOverflow>)
    const trigger = screen.getByRole('button', { name: 'More actions' })
    await user.click(trigger)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveFocus()
  })
})
