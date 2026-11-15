import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ObjectContextMenu, SelectionContextMenu } from './ObjectContextMenu'
import { objectContextMenuItems } from './objectContextMenuModel'

describe('ObjectContextMenu', () => {
  it('builds single-object menu item state', () => {
    expect(objectContextMenuItems({
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      deleteDisabled: false,
    })).toEqual([
      { id: 'open', label: 'Open', disabled: false },
      { id: 'copyLink', label: 'Copy link to object', disabled: false },
      { id: 'done', label: 'Done', disabled: false },
      { id: 'urgent', label: 'Urgent', disabled: false },
      { id: 'pin', label: 'Pin', disabled: false, tooltip: undefined },
      { id: 'archive', label: 'Archive', disabled: false, tooltip: undefined },
      { id: 'snoozeTomorrow', label: 'Snooze', disabled: false, tooltip: undefined },
      { id: 'chat', label: 'Chat', disabled: false, tooltip: undefined },
      { id: 'delete', label: 'Delete', disabled: false, tooltip: undefined },
    ])
  })

  it('adds placement actions for single-object menus that support explicit open modes', () => {
    expect(objectContextMenuItems({
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      deleteDisabled: false,
      canOpenWithMode: true,
    }).map((item) => item.label)).toEqual([
      'Open',
      'Open in Same Group',
      'Replace Current Tab',
      'Copy link to object',
      'Done',
      'Urgent',
      'Pin',
      'Archive',
      'Snooze',
      'Chat',
      'Delete',
    ])
  })

  it('builds batch menu item state with disabled chat and an always-enabled pin', () => {
    expect(objectContextMenuItems({
      isBulk: true,
      workspaceReady: true,
      pinSaved: true,
      allPinned: true,
      deleteDisabled: true,
      deleteTooltip: 'Cannot delete selected items.',
    })).toEqual([
      { id: 'open', label: 'Open', disabled: false },
      { id: 'done', label: 'Done', disabled: false },
      { id: 'urgent', label: 'Urgent', disabled: false },
      { id: 'pin', label: 'Unpin', disabled: false },
      { id: 'archive', label: 'Archive', disabled: false, tooltip: undefined },
      { id: 'snoozeTomorrow', label: 'Snooze', disabled: false, tooltip: undefined },
      { id: 'chat', label: 'Chat', disabled: true, tooltip: 'Chat about one item at a time.' },
      { id: 'delete', label: 'Delete', disabled: true, tooltip: 'Cannot delete selected items.' },
    ])
  })

  it('omits snooze for non-task object menus', () => {
    expect(objectContextMenuItems({
      kind: 'note',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      deleteDisabled: false,
    }).map((item) => item.id)).toEqual(['open', 'copyLink', 'pin', 'archive', 'chat', 'delete'])
  })

  it('adds done to single task menus only when the task is not done', () => {
    expect(objectContextMenuItems({
      kind: 'task',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      taskDone: false,
      deleteDisabled: false,
    }).map((item) => item.label)).toContain('Done')

    expect(objectContextMenuItems({
      kind: 'task',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      taskDone: true,
      deleteDisabled: false,
    }).map((item) => item.label)).not.toContain('Done')
  })

  it('restricts chat-linked task menu items to open done urgent and delete for not-done tasks', () => {
    expect(objectContextMenuItems({
      source: 'chat-linked-object',
      kind: 'task',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      taskDone: false,
      taskUrgent: false,
      deleteDisabled: false,
    }).map((item) => item.label)).toEqual(['Open', 'Done', 'Urgent', 'Delete'])
  })

  it('omits done from chat-linked task menus when the task is already done', () => {
    expect(objectContextMenuItems({
      source: 'chat-linked-object',
      kind: 'task',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      taskDone: true,
      taskUrgent: false,
      deleteDisabled: false,
    }).map((item) => item.label)).toEqual(['Open', 'Urgent', 'Delete'])
  })

  it('adds edit inline first for editable chat-linked task and note menus', () => {
    expect(objectContextMenuItems({
      source: 'chat-linked-object',
      kind: 'task',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      canEditInline: true,
      deleteDisabled: false,
    }).map((item) => item.label)).toEqual(['Edit inline', 'Open', 'Done', 'Urgent', 'Delete'])

    expect(objectContextMenuItems({
      source: 'chat-linked-object',
      kind: 'note',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      canEditInline: true,
      deleteDisabled: false,
    }).map((item) => item.label)).toEqual(['Edit inline', 'Open', 'Delete'])
  })

  it('restricts chat-linked note menu items to open and delete', () => {
    expect(objectContextMenuItems({
      source: 'chat-linked-object',
      kind: 'note',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      deleteDisabled: false,
    }).map((item) => item.label)).toEqual(['Open', 'Delete'])
  })

  it('includes delete in chat object context menus', () => {
    expect(objectContextMenuItems({
      kind: 'chat',
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      archiveSaved: true,
      allArchived: false,
      deleteDisabled: false,
    })).toEqual([
      { id: 'open', label: 'Open', disabled: false },
      { id: 'copyLink', label: 'Copy link to object', disabled: false },
      { id: 'pin', label: 'Pin', disabled: false, tooltip: undefined },
      { id: 'archive', label: 'Archive', disabled: false, tooltip: undefined },
      { id: 'chat', label: 'Chat', disabled: false, tooltip: undefined },
      { id: 'delete', label: 'Delete', disabled: false, tooltip: undefined },
    ])
  })

  it.each([
    { isBulk: false, allArchived: true, label: 'Unarchive' },
    { isBulk: false, allArchived: false, label: 'Archive' },
    { isBulk: true, allArchived: true, label: 'Unarchive' },
    { isBulk: true, allArchived: false, label: 'Archive' },
  ])('labels the archive item $label when isBulk=$isBulk and allArchived=$allArchived', ({ isBulk, allArchived, label }) => {
    const items = objectContextMenuItems({
      isBulk,
      workspaceReady: true,
      pinSaved: true,
      allPinned: false,
      allArchived,
      deleteDisabled: false,
    })
    expect(items.find((item) => item.id === 'archive')?.label).toBe(label)
  })

  it('renders single-object actions with current menu labels and disabled state', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    const onDelete = vi.fn()
    const onToggleArchived = vi.fn()
    const onSnoozeTomorrow = vi.fn()
    render(
      <ObjectContextMenu
        x={10}
        y={20}
        workspaceReady
        pinSaved
        allPinned={false}
        deleteDisabled
        deleteTooltip="Save before deleting."
        onOpen={onOpen}
        onTogglePinned={() => undefined}
        onToggleArchived={onToggleArchived}
        onSnoozeTomorrow={onSnoozeTomorrow}
        onChat={() => undefined}
        onDelete={onDelete}
      />,
    )

    expect(screen.getByRole('menu')).toHaveClass('chat-context-menu')
    expect(screen.getByRole('menuitem', { name: 'Open' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Done' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Pin' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Snooze' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Chat' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Delete' })).not.toHaveAttribute('data-tooltip')
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveClass('menu-item-danger')
    expect(screen.getByRole('menuitem', { name: 'Delete' }).querySelector('.menu-item-icon svg')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Open' }).querySelector('.menu-item-icon svg')).toBeInTheDocument()

    await user.click(screen.getByRole('menuitem', { name: 'Open' }))
    expect(screen.getByRole('menuitem', { name: 'Copy link to object' })).toBeEnabled()
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }))
    await user.click(screen.getByRole('menuitem', { name: 'Snooze' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onToggleArchived).toHaveBeenCalledTimes(1)
    expect(onSnoozeTomorrow).toHaveBeenCalledTimes(1)
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('lists an Open entry for each person pill of the row and opens that person', async () => {
    const user = userEvent.setup()
    const showTag = vi.fn()
    const onOpenPerson = vi.fn()
    render(
      <ObjectContextMenu
        x={10}
        y={20}
        workspaceReady
        pinSaved
        allPinned={false}
        deleteDisabled={false}
        people={[{ personId: 'person_alex', label: 'Alex B' }]}
        pillActions={[{ key: 'tag:home', label: 'Show only tag home', run: showTag }]}
        onOpenPerson={onOpenPerson}
        onOpen={() => undefined}
        onTogglePinned={() => undefined}
        onChat={() => undefined}
        onDelete={() => undefined}
      />,
    )
    await user.click(screen.getByRole('menuitem', { name: 'Open Alex B' }))
    expect(onOpenPerson).toHaveBeenCalledWith('person_alex')
    await user.click(screen.getByRole('menuitem', { name: 'Show only tag home' }))
    expect(showTag).toHaveBeenCalled()
  })

  it('lists the row moves a reorderable row offers and runs one, then closes (X8)', async () => {
    const user = userEvent.setup()
    const onMove = vi.fn(() => true)
    const onMoved = vi.fn()
    render(
      <ObjectContextMenu
        x={10}
        y={20}
        workspaceReady
        pinSaved
        allPinned={false}
        deleteDisabled={false}
        moves={{ moves: ['up', 'down', 'indent', 'outdent'], onMove }}
        onMoved={onMoved}
        onOpen={() => undefined}
        onTogglePinned={() => undefined}
        onChat={() => undefined}
        onDelete={() => undefined}
      />,
    )
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent).filter((label) => /^Move|^Make/.test(label ?? '')))
      .toEqual(['Move up', 'Move down', 'Make subtask', 'Move out'])
    await user.click(screen.getByRole('menuitem', { name: 'Make subtask' }))
    expect(onMove).toHaveBeenCalledWith('indent')
    expect(onMoved).toHaveBeenCalledTimes(1)
  })

  it('builds the open rows from the registry: no second Open, modifier-click hints, and Open and Replace only on iPhone', () => {
    const options = { workspaceReady: true, pinSaved: true, allPinned: false, deleteDisabled: false, canOpenWithMode: true }
    const open = (platform: 'desktop' | 'phone') => objectContextMenuItems({ ...options, platform }).filter((item) => item.id.startsWith('open'))
    expect(open('desktop').map(({ id, label, hint }) => [id, label, hint])).toEqual([
      ['open.newGroup', 'Open', undefined],
      ['open.sameGroup', 'Open in Same Group', '⇧⌘-click'],
      ['open.replace', 'Replace Current Tab', '⌥-click'],
    ])
    expect(open('phone').map((item) => item.label)).toEqual(['Open', 'Replace Current Tab'])
    // A row that opens one way only keeps the one Open.
    expect(objectContextMenuItems({ ...options, canOpenWithMode: false }).filter((item) => item.id.startsWith('open')).map((item) => item.id)).toEqual(['open'])
  })

  it('runs placement actions from object context menus', async () => {
    const user = userEvent.setup()
    const onOpenWithMode = vi.fn()
    render(
      <ObjectContextMenu
        x={10}
        y={20}
        workspaceReady
        pinSaved
        allPinned={false}
        deleteDisabled={false}
        onOpen={() => undefined}
        onOpenWithMode={onOpenWithMode}
        onTogglePinned={() => undefined}
        onToggleArchived={() => undefined}
        onChat={() => undefined}
        onDelete={() => undefined}
      />,
    )

    const sameGroup = screen.getByRole('menuitem', { name: 'Open in Same Group' })
    expect(sameGroup.querySelector('.menu-item-shortcut')).toHaveTextContent('⌘-click')
    // A click hint is shown, never announced as a keyboard shortcut.
    expect(sameGroup).not.toHaveAttribute('aria-keyshortcuts')
    await user.click(screen.getByRole('menuitem', { name: 'Open' }))
    await user.click(screen.getByRole('menuitem', { name: 'Open in Same Group' }))
    await user.click(screen.getByRole('menuitem', { name: 'Replace Current Tab' }))
    expect(onOpenWithMode).toHaveBeenNthCalledWith(1, 'new-group')
    expect(onOpenWithMode).toHaveBeenNthCalledWith(2, 'same-group')
    expect(onOpenWithMode).toHaveBeenNthCalledWith(3, 'replace-current')
  })

  it('runs edit inline from chat-linked context menus', async () => {
    const user = userEvent.setup()
    const onEditInline = vi.fn()
    render(
      <ObjectContextMenu
        x={10}
        y={20}
        source="chat-linked-object"
        kind="note"
        workspaceReady
        pinSaved
        allPinned={false}
        canEditInline
        deleteDisabled={false}
        onEditInline={onEditInline}
        onOpen={() => undefined}
        onTogglePinned={() => undefined}
        onChat={() => undefined}
        onDelete={() => undefined}
      />,
    )

    await user.click(screen.getByRole('menuitem', { name: 'Edit inline' }))
    expect(onEditInline).toHaveBeenCalledTimes(1)
  })

  it('keeps action labels unchanged and disables chat for selection menus', () => {
    render(
      <SelectionContextMenu
        x={10}
        y={20}
        workspaceReady
        pinSaved
        allPinned
        deleteDisabled={false}
        onOpen={() => undefined}
        onTogglePinned={() => undefined}
        onToggleArchived={() => undefined}
        onChat={() => undefined}
        onDelete={() => undefined}
      />,
    )

    expect(screen.getByRole('menuitem', { name: 'Open' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Unpin' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Snooze' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Chat' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Chat' })).not.toHaveAttribute('data-tooltip')
  })

  it('runs the delete action from chat context menus', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    render(
      <ObjectContextMenu
        x={10}
        y={20}
        kind="chat"
        workspaceReady
        pinSaved
        allPinned={false}
        archiveSaved
        deleteDisabled={false}
        onOpen={() => undefined}
        onTogglePinned={() => undefined}
        onToggleArchived={() => undefined}
        onChat={() => undefined}
        onDelete={onDelete}
      />,
    )

    const deleteItem = screen.getByRole('menuitem', { name: 'Delete' })
    expect(deleteItem).toBeEnabled()
    expect(deleteItem).toHaveClass('menu-item-danger')
    await user.click(deleteItem)
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('copies the object link from the menu', async () => {
    const user = userEvent.setup()
    const onCopyLink = vi.fn()
    render(
      <ObjectContextMenu
        x={10}
        y={20}
        workspaceReady
        pinSaved
        allPinned={false}
        deleteDisabled={false}
        onOpen={() => undefined}
        onCopyLink={onCopyLink}
        onTogglePinned={() => undefined}
        onChat={() => undefined}
        onDelete={() => undefined}
      />,
    )
    await user.click(screen.getByRole('menuitem', { name: 'Copy link to object' }))
    expect(onCopyLink).toHaveBeenCalledTimes(1)
  })
})
