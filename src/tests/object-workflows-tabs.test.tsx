import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { menuItemLabel } from '../menu/menuRegistryYaml.testkit'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, appSettingsForTestVault, windowSessionGroupsForTestLayout, clickLastEnabledButton, findChatComposer, findPanelAction, installWorkspaceApi, openTabContextMenu, dockRowOf, findTabRestoreNotice } from '../test/appTestUtils'
import { openSidebarSection, seedVaultFiles } from './objectWorkflowTestHelpers'
import { formatLocalDate } from '../domain/dateDisplay'
import { taskToml } from './object-workflows-3Shared'
import { at } from '../test/at';
import { vaultTextWriteSpy } from '../test/vaultTextWrites'

function configureRestoredTabs(
  api: ReturnType<typeof installWorkspaceApi>,
  layout: Parameters<typeof windowSessionGroupsForTestLayout>[0],
) {
  api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
    windowSession: { groups: windowSessionGroupsForTestLayout(layout) },
  }))
}
async function restoreConfiguredTabs() {
  await findTabRestoreNotice()
}
async function openTaskAndProjectListTabs(user: ReturnType<typeof userEvent.setup>) {
  await openSidebarSection(user, /^tasks$/i)
  await openSidebarSection(user, /^projects$/i)
}

describe('Poutine object workflows 3', () => {
  setupAppTestLifecycle()

  it('opens new object editors in their own tab groups', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task Review group opening')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    const newTaskButton = await screen.findByRole('button', { name: 'New task' })
    expect(newTaskButton).toHaveClass('list-create-button')
    await user.click(newTaskButton)

    expect(await screen.findByRole('tab', { name: /^new task$/i })).toBeInTheDocument()
    expect(screen.getAllByRole('region', { name: /workspace tab group/i }).length).toBeGreaterThan(1)
  })
  it('expands and restores a tab panel from the tab header menu', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /new task/i)
    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    const workspaceTabs = screen.getByLabelText('Workspace tabs')

    await user.click(within(openTabContextMenu(/new task/i, rightGroup)).getByRole('menuitem', { name: /^expand panel$/i }))

    expect(workspaceTabs).toHaveClass('is-panel-expanded')
    expect(within(openTabContextMenu(/new task/i, rightGroup)).getByRole('menuitem', { name: /^restore panel size$/i })).toBeInTheDocument()

    await user.click(within(openTabContextMenu(/new task/i, rightGroup)).getByRole('menuitem', { name: /^restore panel size$/i }))

    expect(workspaceTabs).not.toHaveClass('is-panel-expanded')
    expect(within(openTabContextMenu(/new task/i, rightGroup)).getByRole('menuitem', { name: /^expand panel$/i })).toBeInTheDocument()
  })
  it('opens an object row in a new group on a plain click and in the same group from its context menu (R26d)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/task/task_openmenu.toml': taskToml({ id: 'task_openmenu', name: 'Open menu task' }),
      '/vault/task/task_samegroup.toml': taskToml({ id: 'task_samegroup', name: 'Same group task' }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    const tasksGroup = () => screen.getAllByRole('region', { name: /workspace tab group/i }).find((region) => within(region).queryByRole('tab', { name: /^tasks$/i })) as HTMLElement
    const groupCount = () => screen.getAllByRole('region', { name: /workspace tab group/i }).length
    const taskRow = (name: RegExp) => within(tasksGroup()).getAllByRole('button', { name }).map(dockRowOf).find((button) => button.classList.contains('dock-row')) as HTMLElement
    await within(tasksGroup()).findAllByRole('button', { name: /Open menu task/i })
    const groupsBefore = groupCount()

    // A plain click opens a new group beside the list (openModeForClick).
    await user.click(taskRow(/Open menu task/i))
    expect(await screen.findByRole('tab', { name: /Open menu task/i })).toBeInTheDocument()
    expect(groupCount()).toBe(groupsBefore + 1)
    expect(within(tasksGroup()).queryByRole('tab', { name: /Open menu task/i })).not.toBeInTheDocument()

    // The row's menu offers the registry's open rows; Open in same group stays in the list's group.
    await user.click(within(tasksGroup()).getByRole('tab', { name: /^tasks$/i }))
    fireEvent.contextMenu(taskRow(/Same group task/i), { clientX: 48, clientY: 48 })
    expect(await screen.findByRole('menuitem', { name: /^open$/i })).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: /^open in same group$/i }))
    expect(await within(tasksGroup()).findByRole('tab', { name: /Same group task/i })).toBeInTheDocument()
    expect(groupCount()).toBe(groupsBefore + 1)
  })
  it('keeps the selected tab grabber visible inside its group', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    })
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await user.click(screen.getByRole('button', { name: /new person/i }))

    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    const activeTab = within(rightGroup).getByRole('tab', { name: /new person/i }).closest('.workspace-tab')
    expect(activeTab).toHaveAttribute('data-active', 'true')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  })
  it('opens utility panels in a separate right-side tab group', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^settings$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    expect(screen.getByRole('tab', { name: /^people$/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^settings$/i }))

    expect(screen.getByRole('tab', { name: /^settings$/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^people$/i })).toBeInTheDocument()
    expect(screen.getAllByRole('region', { name: /workspace tab group/i }).length).toBeGreaterThan(1)
  })
  it('shows due tasks in calendar and opens a date tab', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 20 })
    api.__vault.writeObject('transcript', {
      id: 'transcript_260520_0900',
      name: 'Calendar transcript',
      date: '2026-05-20',
      projectId: undefined,
      taskId: undefined,
      participants: ['person_riley'],
      transcript: 'Calendar transcript notes',
      taskSuggestions: [],
      createdAt: '2026-05-20T09:00:00.000Z',
      updatedAt: '2026-05-20T09:00:00.000Z',
      pinned: false,
      archived: false,
    })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task Review calendar dueDate:2026-05-20')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('Review calendar'),
    ))
    const chatTabs = screen.getAllByRole('tab', { name: /new chat|conversation|\/task/i })
    await user.click(chatTabs.at(-1) as HTMLElement)
    await user.type(await findChatComposer(user), '/task title:"Closed calendar" dueDate:2026-05-20 status:done')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getAllByText(/Closed calendar/).length).toBeGreaterThan(0))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('Closed calendar'),
    ))
    const finalChatTabs = screen.getAllByRole('tab', { name: /new chat|conversation|\/task/i })
    await user.click(finalChatTabs.at(-1) as HTMLElement)
    await user.type(await findChatComposer(user), '/note body:"Calendar note"')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getAllByText(/Calendar note/).length).toBeGreaterThan(0))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/note\/note_[a-z0-9]{8}.md$/),
      expect.stringContaining('Calendar note'),
    ))

    await user.click(screen.getByRole('button', { name: /^calendar$/i }))
    const calendarPanel = await screen.findByRole('region', { name: /^calendar$/i })
    expect(within(calendarPanel).getByLabelText('Filter calendar items')).toHaveAttribute('placeholder', 'Search')
    expect(screen.getByRole('checkbox', { name: /^tasks$/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /^open tasks only$/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /^transcripts$/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /^notes$/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /^papers$/i })).toBeChecked()
    expect(screen.getByRole('button', { name: /previous month/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /next month/i })).toBeInTheDocument()
    // The calendar reads the month it shows (READ-1): go to May 2026, the seeded items' month.
    const now = new Date()
    const monthsAway = (now.getFullYear() - 2026) * 12 + now.getMonth() - 4
    for (let step = 0; step < Math.abs(monthsAway); step += 1) {
      await user.click(screen.getByRole('button', { name: monthsAway > 0 ? /previous month/i : /next month/i }))
    }
    // A11-15: a day button names its weekday, date and items; the weekday heads stay in the accessibility tree.
    expect(within(calendarPanel).getByRole('button', { name: new RegExp(`^${formatLocalDate('2026-05-20', 'weekdayDate')}, 1 task.*1 overdue.*1 transcript`, 'i') })).toBeInTheDocument()
    expect(within(calendarPanel).getByText('Wed')).not.toHaveAttribute('aria-hidden')
    // The calendar's List view (a note's toolbar has a List menu button too).
    await user.click(within(calendarPanel).getByRole('button', { name: /^list$/i }))
    const calendarListRow = within(calendarPanel).getByRole('button', { name: /1 task.*1 overdue.*1 transcript/i })
    expect(calendarListRow).toBeInTheDocument()
    expect(calendarListRow.querySelector('svg')).not.toBeInTheDocument()
    expect(within(calendarPanel).queryByText('Closed calendar')).not.toBeInTheDocument()
    const calendarDateLabel = formatLocalDate('2026-05-20', 'weekdayDate')
    await user.click(within(calendarPanel).getByRole('button', { name: new RegExp(calendarDateLabel, 'i') }))

    expect(await screen.findByRole('tab', { name: calendarDateLabel })).toBeInTheDocument()
    const datePanel = await screen.findByRole('region', { name: calendarDateLabel })
    expect(within(datePanel).getAllByText('Review calendar').length).toBeGreaterThan(0)
    const taskCalendarRow = within(datePanel).getByRole('button', { name: /Review calendar/i })
    expect(taskCalendarRow).toBeInTheDocument()
    expect(await findPanelAction(user, datePanel, /chat about day/i)).toBeInTheDocument()
    expect(within(datePanel).queryByText(/transcript_\d{6}_\d{4}/i)).not.toBeInTheDocument()
    expect(within(datePanel).getAllByText(/Calendar transcript/i).length).toBeGreaterThan(0)
    const transcriptCalendarText = at(within(datePanel).getAllByText(/Calendar transcript/i), 0)
    expect(transcriptCalendarText.closest('.dock-row')).toHaveClass('dock-row-muted-surface')
    expect(transcriptCalendarText.closest('.dock-row')).not.toHaveClass('dock-row-with-icon')
    expect(within(datePanel).queryByText('Closed calendar')).not.toBeInTheDocument()
    await user.click(within(datePanel).getByRole('checkbox', { name: /^open tasks only$/i }))
    expect(await within(datePanel).findByText('Closed calendar')).toBeInTheDocument()
    await user.click(within(datePanel).getByRole('checkbox', { name: /^transcripts$/i }))
    expect(within(datePanel).queryByText(/Transcript May 20, 2026/)).not.toBeInTheDocument()
    await user.click(within(datePanel).getByRole('checkbox', { name: /^tasks$/i }))
    expect(within(datePanel).queryByText('Review calendar')).not.toBeInTheDocument()
    expect(within(datePanel).queryByText('Closed calendar')).not.toBeInTheDocument()
  }, 30_000)
  it('opens workspace lists as independent closable tabs', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openTaskAndProjectListTabs(user)

    expect(screen.getByRole('tab', { name: /task/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /project/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /new project/i })).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /task/i }))
    expect(screen.getByRole('button', { name: /new task/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /close tab task/i }))

    expect(screen.queryByRole('button', { name: /new task/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /new project/i })).toBeInTheDocument()
  })
  it('opens navigation tabs in separate workspace groups', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openTaskAndProjectListTabs(user)

    expect(screen.getByRole('tab', { name: /task/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /project/i })).toBeInTheDocument()
    expect(screen.getAllByRole('region', { name: /workspace tab group/i }).length).toBeGreaterThan(1)
  })
  it('closes object tabs without dragging them into a split group', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openSidebarSection(user, /^people$/i)
    await user.click(screen.getByRole('button', { name: /new person/i }))
    expect(await screen.findByRole('tab', { name: /new person/i })).toBeInTheDocument()

    const workspaceTabs = screen.getByLabelText('Workspace tabs')
    vi.spyOn(workspaceTabs, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      top: 0,
      right: 800,
      bottom: 600,
      left: 0,
      toJSON: () => ({}),
    })
    const closeButton = screen.getByRole('button', { name: /close tab new person/i })

    fireEvent.mouseDown(closeButton)
    fireEvent.mouseUp(workspaceTabs, { clientX: 700 })
    fireEvent.click(closeButton)

    expect(screen.queryByRole('tab', { name: /new person/i })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^people$/i })).toBeInTheDocument()
  })
  it('opens a tab context menu with group-scoped and global close actions', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    const projectsTab = await screen.findByRole('tab', { name: /^projects$/i })

    fireEvent.contextMenu(projectsTab.closest('.workspace-tab') ?? projectsTab)

    expect(screen.getByRole('tab', { name: /^projects$/i })).toBeInTheDocument()
    // The registry's tab surface (M1): a list tab has no title to rename and no raw file.
    expect(screen.getAllByRole('menuitem').map(menuItemLabel)).toEqual([
      'Expand panel',
      'Move to new group',
      'Close Tab',
      'Close tabs to right',
      'Close tabs to left',
      'Close other tabs',
      'Close tabs in group',
      'Close all tabs',
    ])
    expect(screen.getByRole('menuitem', { name: /close tabs to right/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /close tabs to left/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /close other tabs/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /close tabs in group/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /^close all tabs$/i })).toBeInTheDocument()
    for (const item of screen.getAllByRole('menuitem')) {
      expect(item.querySelector('.menu-item-icon')).not.toBeNull()
      expect(item.querySelector('.menu-item-label')).not.toBeNull()
    }

    await user.click(screen.getByRole('menuitem', { name: /^expand panel$/i }))

    expect(screen.getByRole('tab', { name: /^projects$/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^people$/i })).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
  it('closes neighboring tabs only within the same tab group', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    configureRestoredTabs(api, {
      activeWorkspaceTabId: 'list:tasks',
      activeRightWorkspaceTabIds: ['list:projects'],
      rightWorkspaceTabGroups: [['list:tasks', 'list:projects', 'list:people']],
      workspacePanels: [
        { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
        { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
        { id: 'list:people', vaultId: 'vault_test', type: 'list', section: 'people' },
      ],
    })
    await renderBootedApp()

    await restoreConfiguredTabs()
    const projectsTab = await screen.findByRole('tab', { name: /^projects$/i })

    fireEvent.contextMenu(projectsTab.closest('.workspace-tab') ?? projectsTab)
    await user.click(screen.getByRole('menuitem', { name: /close tabs to right/i }))

    expect(screen.getByRole('tab', { name: /^tasks$/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^projects$/i })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /^people$/i })).not.toBeInTheDocument()
  })
  it('closes other tabs only within the same tab group', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    configureRestoredTabs(api, {
      activeWorkspaceTabId: 'list:notes',
      activeRightWorkspaceTabIds: ['list:projects'],
      rightWorkspaceTabGroups: [['list:tasks', 'list:projects']],
      workspacePanels: [
        { id: 'list:notes', vaultId: 'vault_test', type: 'list', section: 'notes' },
        { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
        { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
      ],
    })
    await renderBootedApp()

    await restoreConfiguredTabs()
    const projectsTab = await screen.findByRole('tab', { name: /^projects$/i })

    fireEvent.contextMenu(projectsTab.closest('.workspace-tab') ?? projectsTab)
    await user.click(screen.getByRole('menuitem', { name: /close other tabs/i }))

    expect(screen.getByRole('tab', { name: /^notes$/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^projects$/i })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /^tasks$/i })).not.toBeInTheDocument()
  })
  it('closes all tabs in a group or all tabs globally from the tab context menu', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    configureRestoredTabs(api, {
      activeWorkspaceTabId: 'list:notes',
      activeRightWorkspaceTabIds: ['list:tasks'],
      rightWorkspaceTabGroups: [['list:tasks', 'list:projects']],
      workspacePanels: [
        { id: 'list:notes', vaultId: 'vault_test', type: 'list', section: 'notes' },
        { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
        { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
      ],
    })
    await renderBootedApp()

    await restoreConfiguredTabs()
    const tasksTab = await screen.findByRole('tab', { name: /^tasks$/i })
    fireEvent.contextMenu(tasksTab.closest('.workspace-tab') ?? tasksTab)
    await user.click(screen.getByRole('menuitem', { name: /close tabs in group/i }))

    expect(screen.getByRole('tab', { name: /^notes$/i })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /^tasks$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /^projects$/i })).not.toBeInTheDocument()

    const notesTab = screen.getByRole('tab', { name: /^notes$/i })
    fireEvent.contextMenu(notesTab.closest('.workspace-tab') ?? notesTab)
    await user.click(screen.getByRole('menuitem', { name: /^close all tabs$/i }))

    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
  })
})

