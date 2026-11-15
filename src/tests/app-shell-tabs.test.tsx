import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, appSettingsForTestVault, windowSessionGroupsForTestLayout, installWorkspaceApi, openPanelActionMenu, findTabRestoreNotice } from '../test/appTestUtils'
import { openSidebarSection } from './objectWorkflowTestHelpers'
import App from '../App'
import { at } from '../test/at';

describe('Poutine app shell', () => {
  setupAppTestLifecycle()

  function listSavedTab(section: string) {
    return { id: `list:${section}`, type: `${section}-list`, objectId: section }
  }
  function chatSavedTab(id = 'chat_abc12345') {
    return { id: `chat:${id}`, type: 'chat', objectId: id }
  }
  function savedGroup(id: string, tabs: Array<ReturnType<typeof listSavedTab> | ReturnType<typeof chatSavedTab>>, width = 50, activeTabId = tabs.at(-1)?.id) {
    return { id, width, activeTabId, tabs }
  }
  function rect(left: number, width: number, height = 600) {
    return {
      x: left,
      y: 0,
      width,
      height,
      top: 0,
      right: left + width,
      bottom: height,
      left,
      toJSON: () => ({}),
    }
  }
  function mockElementRect(element: HTMLElement, left: number, width: number, height = 600) {
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(rect(left, width, height))
  }
  function mockElementFromPoint(element: Element | null) {
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: vi.fn(() => element),
    })
  }
  function mockWorkspaceTabsRect(width = 800) {
    const workspaceTabs = screen.getByLabelText('Workspace tabs')
    mockElementRect(workspaceTabs, 0, width)
    return workspaceTabs
  }
  function mockWorkspaceGroupContainerRect(width = 1000) {
    const groups = document.querySelector<HTMLElement>('.workspace-tab-groups')
    expect(groups).not.toBeNull()
    mockElementRect(groups as HTMLElement, 0, width)
    return groups as HTMLElement
  }
  function installSavedWindowGroups(groups: ReturnType<typeof savedGroup>[]) {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: groups.map((group, index) => ({ ...group, side: index === 0 ? 'left' : 'right' })) },
    }))
    return api
  }
  async function restoreSavedTabs() {
    await findTabRestoreNotice()
  }
  function expectTabInGroup(group: HTMLElement, name: RegExp) {
    expect(within(group).getByRole('tab', { name })).toBeInTheDocument()
  }
  function expectSomeGroupHasTab(groups: HTMLElement[], name: RegExp) {
    expect(groups.some((tabGroup) => within(tabGroup).queryByRole('tab', { name }))).toBe(true)
  }
  async function setupTwoGroupTabDrag(user: ReturnType<typeof userEvent.setup>, firstRect: [number, number], secondRect: [number, number], hitElement: Element | null) {
    installSavedWindowGroups([savedGroup('group_1', [listSavedTab('tasks')]), savedGroup('group_2', [listSavedTab('people')])])
    render(<App />)
    await restoreSavedTabs()
    const workspaceTabs = mockWorkspaceTabsRect()
    const firstGroup = screen.getByRole('region', { name: /left workspace tab group/i })
    const secondGroup = screen.getByRole('region', { name: /right workspace tab group/i })
    mockElementRect(firstGroup, firstRect[0], firstRect[1])
    mockElementRect(secondGroup, secondRect[0], secondRect[1])
    mockElementFromPoint(hitElement)
    const peopleTab = within(secondGroup).getByRole('tab', { name: /^people$/i }).closest('.workspace-tab') as HTMLElement
    return { workspaceTabs, firstGroup, peopleTab }
  }
  async function openChatsWithResizeHandle(user: ReturnType<typeof userEvent.setup>) {
    const api = installWorkspaceApi()
    await renderBootedApp()
    await user.click(screen.getByRole('button', { name: /^chats$/i }))
    await screen.findByRole('region', { name: /right workspace tab group/i })
    const groups = mockWorkspaceGroupContainerRect()
    const resizeHandle = screen.getByRole('separator', { name: /resize workspace groups/i })
    return { api, groups, resizeHandle }
  }
  async function expectWorkspaceGroupSharesSaved(api: ReturnType<typeof installWorkspaceApi>, groups: HTMLElement, shares: number[]) {
    const columns = shares.map((share) => `minmax(0, ${share}fr)`).join(' ')
    await waitFor(() => expect(groups).toHaveStyle({ '--workspace-group-columns': columns }))
    await waitFor(() => expect(api.saveWindowTabLayout).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'window_1',
      layout: expect.objectContaining({
        workspaceGroupShares: shares,
      }),
    })))
    expect(api.writeAppSettings).not.toHaveBeenCalledWith(expect.objectContaining({ windows: expect.anything() }))
  }
  async function openTasksTabForGroupDrag(user: ReturnType<typeof userEvent.setup>) {
    installWorkspaceApi()
    render(<App />)

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled(), { timeout: 10_000 })
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    const workspaceTabs = mockWorkspaceTabsRect()
    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    const tasksTab = within(rightGroup).getByRole('tab', { name: /^tasks$/i }).closest('.workspace-tab') as HTMLElement
    const leftGroup = screen.getByRole('region', { name: /left workspace tab group/i })
    mockElementFromPoint(leftGroup)
    return { workspaceTabs, tasksTab, leftGroup }
  }
  it('moves keyboard focus into the tab a sidebar button opens, a tabpanel named by its tab (49c)', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const settingsButton = screen.getByRole('button', { name: /^settings$/i })
    await user.click(settingsButton)

    const settingsPanel = await screen.findByRole('tabpanel', { name: /^settings$/i })
    await waitFor(() => expect(settingsPanel).toContainElement(document.activeElement as HTMLElement))
    expect(settingsButton).not.toHaveFocus()
  })

  it('closes a panel-owned filter popover when its tab closes', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^search$/i }))
    const search = await screen.findByLabelText(/^search vault$/i)
    const searchPanel = search.closest('.workspace-panel-card') as HTMLElement

    await user.click(within(searchPanel).getByRole('button', { name: 'Search filter options' }))
    expect(screen.getByRole('dialog', { name: /^search filters$/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^close tab search$/i }))

    expect(screen.queryByRole('dialog', { name: /^search filters$/i })).not.toBeInTheDocument()
  })
  it('shows tab placement actions from sidebar tab button context menus', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    fireEvent.contextMenu(screen.getByRole('button', { name: /^projects$/i }), { clientX: 20, clientY: 30 })

    const menu = screen.getByRole('menu', { name: /open project/i })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Open',
      'Open in Same Group',
      'Replace Current Tab',
    ])

    await user.click(within(menu).getByRole('menuitem', { name: /open in same group/i }))
    expect(await screen.findByRole('tab', { name: /project/i })).toBeInTheDocument()

    fireEvent.contextMenu(screen.getByRole('button', { name: /^projects$/i }), { clientX: 20, clientY: 30 })
    const openProjectsMenu = screen.getByRole('menu', { name: /open project/i })
    expect(within(openProjectsMenu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Focus open tab',
      'Open new instance in new group',
      'Open new instance in same group',
    ])
    await user.click(within(openProjectsMenu).getByRole('menuitem', { name: /open new instance in same group/i }))
    expect(await screen.findByRole('tab', { name: /^projects 2$/i })).toBeInTheDocument()

    fireEvent.contextMenu(screen.getByRole('button', { name: /create project from sidebar/i }), { clientX: 20, clientY: 30 })
    expect(screen.getByRole('menu', { name: /open create project from sidebar/i })).toBeInTheDocument()

    fireEvent.contextMenu(screen.getByRole('button', { name: /^settings$/i }), { clientX: 20, clientY: 30 })
    expect(screen.getByRole('menu', { name: /open settings/i })).toBeInTheDocument()
  })
  it('shows a right split drop preview while dragging a tab', async () => {
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('tab', { name: /chat/i })).toBeInTheDocument())
    const workspaceTabs = mockWorkspaceTabsRect()

    const chatTab = screen.getByRole('tab', { name: /chat/i }).closest('.workspace-tab') as HTMLElement
    fireEvent.pointerDown(chatTab, { button: 0, isPrimary: true, clientX: 120, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 620, clientY: 20, pointerId: 1 })

    expect(workspaceTabs).toHaveAttribute('data-drop-preview', 'right')
    fireEvent.pointerCancel(window, { pointerId: 1 })
  })
  it('only shows workspace tab tooltips for ellipsized labels', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openSidebarSection(user, /^tasks$/i)

    const tasksTab = await screen.findByRole('tab', { name: /^tasks$/i })
    fireEvent.pointerEnter(tasksTab)
    expect(tasksTab).not.toHaveAttribute('data-tooltip')

    const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(180)
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80)

    fireEvent.pointerEnter(tasksTab)
    expect(tasksTab).toHaveAttribute('data-tooltip', 'Tasks')

    fireEvent.pointerLeave(tasksTab)
    expect(tasksTab).not.toHaveAttribute('data-tooltip')

    scrollWidth.mockRestore()
    clientWidth.mockRestore()
  })
  it('moves a tab into another workspace group without swapping tabs', async () => {
    const user = userEvent.setup()
    const { workspaceTabs, peopleTab } = await setupTwoGroupTabDrag(user, [0, 396], [404, 396], null)
    mockElementFromPoint(screen.getByRole('region', { name: /left workspace tab group/i }))
    fireEvent.pointerDown(peopleTab, { button: 0, isPrimary: true, clientX: 620, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 180, clientY: 20, pointerId: 1 })
    await waitFor(() => expect(workspaceTabs).toHaveAttribute('data-drop-preview', 'left'))
    fireEvent.pointerUp(window, { clientX: 180, clientY: 20, pointerId: 1 })

    const mergedGroup = await screen.findByRole('region', { name: /left workspace tab group/i })
    expectTabInGroup(mergedGroup, /^tasks$/i)
    expectTabInGroup(mergedGroup, /^people$/i)
    expect(screen.getAllByRole('region', { name: /workspace tab group/i })).toHaveLength(1)
  })
  it('drops tabs into the leftmost right-side workspace group from its left edge', async () => {
    const user = userEvent.setup()
    const { workspaceTabs, peopleTab } = await setupTwoGroupTabDrag(user, [120, 280], [408, 280], null)
    fireEvent.pointerDown(peopleTab, { button: 0, isPrimary: true, clientX: 540, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 110, clientY: 20, pointerId: 1 })
    await waitFor(() => expect(workspaceTabs).toHaveAttribute('data-drop-preview', 'left'))
    fireEvent.pointerUp(window, { clientX: 110, clientY: 20, pointerId: 1 })

    const mergedGroup = await screen.findByRole('region', { name: /left workspace tab group/i })
    expectTabInGroup(mergedGroup, /^tasks$/i)
    expectTabInGroup(mergedGroup, /^people$/i)
    expect(screen.getAllByRole('region', { name: /workspace tab group/i })).toHaveLength(1)
  })
  it('moves a tab to its own group from the tab context menu', async () => {
    const user = userEvent.setup()
    installSavedWindowGroups([savedGroup('group_1', [chatSavedTab()]), savedGroup('group_2', [listSavedTab('tasks'), listSavedTab('people')])])
    await renderBootedApp()

    await restoreSavedTabs()
    const group = await screen.findByRole('region', { name: /right workspace tab group/i })
    const peopleTab = within(group).getByRole('tab', { name: /^people$/i }).closest('.workspace-tab') as HTMLElement

    fireEvent.contextMenu(peopleTab)
    const moveItem = await screen.findByRole('menuitem', { name: /^move to new group$/i })
    expect(moveItem).toBeEnabled()
    await user.click(moveItem)

    await waitFor(() => {
      const groups = screen.getAllByRole('region', { name: /workspace tab group/i })
      expect(groups.some((tabGroup) => within(tabGroup).queryByRole('tab', { name: /^tasks$/i }))).toBe(true)
      expect(groups.some((tabGroup) => within(tabGroup).queryByRole('tab', { name: /^people$/i }))).toBe(true)
      expect(groups.some((tabGroup) => (
        within(tabGroup).queryByRole('tab', { name: /^tasks$/i })
        && within(tabGroup).queryByRole('tab', { name: /^people$/i })
      ))).toBe(false)
    })
    const groups = screen.getAllByRole('region', { name: /workspace tab group/i })
    expectSomeGroupHasTab(groups, /^tasks$/i)
    expectSomeGroupHasTab(groups, /^people$/i)
  })
  it('disables moving a tab to its own group when it is already alone', async () => {
    installSavedWindowGroups([savedGroup('group_1', [chatSavedTab()]), savedGroup('group_2', [listSavedTab('tasks')])])
    await renderBootedApp()

    await restoreSavedTabs()
    const group = await screen.findByRole('region', { name: /right workspace tab group/i })
    const tasksTab = within(group).getByRole('tab', { name: /^tasks$/i }).closest('.workspace-tab') as HTMLElement

    fireEvent.contextMenu(tasksTab)

    expect(await screen.findByRole('menuitem', { name: /^move to new group$/i })).toBeDisabled()
  })
  it('dismisses workspace tab context menus with Escape and outside clicks', async () => {
    installSavedWindowGroups([savedGroup('group_1', [chatSavedTab()]), savedGroup('group_2', [listSavedTab('tasks'), listSavedTab('people')])])
    await renderBootedApp()

    await restoreSavedTabs()
    const group = await screen.findByRole('region', { name: /right workspace tab group/i })
    const tasksTab = within(group).getByRole('tab', { name: /^tasks$/i }).closest('.workspace-tab') as HTMLElement

    fireEvent.contextMenu(tasksTab)
    expect(await screen.findByRole('menu')).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    fireEvent.contextMenu(tasksTab)
    expect(await screen.findByRole('menu')).toBeInTheDocument()

    fireEvent.click(document.body)
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  })
  it('moves tabs between workspace groups with pointer dragging', async () => {
    const user = userEvent.setup()
    const { workspaceTabs, tasksTab } = await openTasksTabForGroupDrag(user)
    fireEvent.pointerDown(tasksTab, { button: 0, isPrimary: true, clientX: 680, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 120, clientY: 20, pointerId: 1 })

    await waitFor(() => expect(workspaceTabs).toHaveAttribute('data-drop-preview', 'left'))

    fireEvent.pointerUp(window, { clientX: 120, clientY: 20, pointerId: 1 })

    await waitFor(() => expect(screen.queryByRole('region', { name: /right workspace tab group/i })).not.toBeInTheDocument())
    expect(within(screen.getByRole('region', { name: /left workspace tab group/i })).getByRole('tab', { name: /^tasks$/i })).toBeInTheDocument()
  })
  it('moves tabs between workspace groups with touch dragging', async () => {
    const user = userEvent.setup()
    const { workspaceTabs, tasksTab } = await openTasksTabForGroupDrag(user)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.touchStart(tasksTab, { touches: [{ identifier: 1, clientX: 680, clientY: 20 }] })
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    fireEvent.touchMove(window, { touches: [{ identifier: 1, clientX: 120, clientY: 20 }] })
    await waitFor(() => expect(workspaceTabs).toHaveAttribute('data-drop-preview', 'left'))
    fireEvent.touchEnd(window, { changedTouches: [{ identifier: 1, clientX: 120, clientY: 20 }] })
    vi.useRealTimers()

    await waitFor(() => expect(screen.queryByRole('region', { name: /right workspace tab group/i })).not.toBeInTheDocument())
    expect(within(screen.getByRole('region', { name: /left workspace tab group/i })).getByRole('tab', { name: /^tasks$/i })).toBeInTheDocument()
  })
  it('closes workspace tabs from touch on the close button', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openSidebarSection(user, /^tasks$/i)
    expect(await screen.findByRole('tab', { name: /^tasks$/i })).toBeInTheDocument()

    fireEvent.touchEnd(screen.getByRole('button', { name: /^close tab tasks$/i }), {
      changedTouches: [{ identifier: 1, clientX: 0, clientY: 0 }],
    })

    await waitFor(() => expect(screen.queryByRole('tab', { name: /^tasks$/i })).not.toBeInTheDocument())
  })
  it('moves tabs between workspace groups with mouse dragging', async () => {
    const user = userEvent.setup()
    const { workspaceTabs, tasksTab } = await openTasksTabForGroupDrag(user)
    fireEvent.mouseDown(tasksTab, { button: 0, clientX: 680, clientY: 20 })
    fireEvent.mouseMove(window, { clientX: 120, clientY: 20 })
    await waitFor(() => expect(workspaceTabs).toHaveAttribute('data-drop-preview', 'left'))
    fireEvent.mouseUp(window, { clientX: 120, clientY: 20 })

    await waitFor(() => expect(screen.queryByRole('region', { name: /right workspace tab group/i })).not.toBeInTheDocument())
    expect(within(screen.getByRole('region', { name: /left workspace tab group/i })).getByRole('tab', { name: /^tasks$/i })).toBeInTheDocument()
  })
  it('splits a tab into a new group when dropped on the far right of its current group', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: [savedGroup('group_1', [listSavedTab('tasks')]), savedGroup('group_2', [chatSavedTab(), listSavedTab('people')])].map((group, index) => ({ ...group, side: index === 0 ? 'left' : 'right' })) },
    }))
    await renderBootedApp()

    await findTabRestoreNotice()
    mockWorkspaceTabsRect(900)
    const group = screen.getByRole('region', { name: /right workspace tab group/i })
    mockElementRect(group, 0, 900)
    mockElementFromPoint(group)
    const peopleTabContainer = within(group).getByRole('tab', { name: /^people$/i }).closest('.workspace-tab') as HTMLElement

    fireEvent.pointerDown(peopleTabContainer, { button: 0, isPrimary: true, clientX: 420, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 840, clientY: 20, pointerId: 1 })
    fireEvent.pointerUp(window, { clientX: 840, clientY: 20, pointerId: 1 })

    await waitFor(() => {
      const groups = screen.getAllByRole('region', { name: /workspace tab group/i })
      expect(groups.some((tabGroup) => within(tabGroup).queryByRole('tab', { name: /^people$/i }))).toBe(true)
      const peopleGroup = groups.find((tabGroup) => within(tabGroup).queryByRole('tab', { name: /^people$/i }))
      expect(peopleGroup ? within(peopleGroup).getAllByRole('tab') : []).toHaveLength(1)
    })
    const groups = screen.getAllByRole('region', { name: /workspace tab group/i })
    expect(groups.some((tabGroup) => within(tabGroup).queryByRole('tab', { name: /^people$/i }))).toBe(true)
  })
  it('treats the active chat as a closeable tab', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /close tab chat/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /close tab chat/i }))

    expect(screen.queryByPlaceholderText('Type a message or slash command')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /open current chat/i })).not.toBeInTheDocument()
  })
  it('shows the chat action but no new-chat button on the individual chat tab', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const currentChat = screen.getByRole('region', { name: /^current chat$/i })
    await waitFor(() => expect(within(currentChat).getByRole('button', { name: /^more actions$/i })).toBeEnabled())
    const chatPanel = within(currentChat).getByRole('button', { name: /^more actions$/i }).closest('.active-chat-panel') as HTMLElement
    const actionMenu = await openPanelActionMenu(user, chatPanel)
    expect(within(actionMenu).getByRole('menuitem', { name: /^messages$/i })).toBeEnabled()
    expect(within(chatPanel).queryByRole('button', { name: /^new chat$/i })).not.toBeInTheDocument()
  })
  it('keeps unsaved composer text scoped to each chat panel', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /create chat from sidebar/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /create chat from sidebar/i }))

    // The new chat opens in a group of its own (plan addendum 4), so each group shows its own composer.
    const chatTabs = screen.getAllByRole('tab', { name: /^new chat$/i })
    expect(chatTabs.length).toBeGreaterThanOrEqual(2)
    const composerOf = (tab: HTMLElement) => within(tab.closest('[data-workspace-group]') as HTMLElement).getByPlaceholderText('Type a message or slash command')
    await user.click(chatTabs.at(-1)!)
    await user.type(composerOf(chatTabs.at(-1)!), 'draft for second chat')

    await user.click(at(chatTabs, 0))

    expect(composerOf(at(chatTabs, 0))).toHaveValue('')
    expect(composerOf(chatTabs.at(-1)!)).toHaveValue('draft for second chat')
  })
  it('resizes the split between workspace tab groups', async () => {
    const user = userEvent.setup()
    const { api, groups, resizeHandle } = await openChatsWithResizeHandle(user)
    fireEvent.pointerDown(resizeHandle, { clientX: 500, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 650, pointerId: 1 })
    fireEvent.pointerUp(window, { clientX: 650, pointerId: 1 })

    await expectWorkspaceGroupSharesSaved(api, groups, [65, 35])
  })
  it('resizes the split between workspace tab groups with touch dragging', async () => {
    const user = userEvent.setup()
    const { api, groups, resizeHandle } = await openChatsWithResizeHandle(user)
    fireEvent.touchStart(resizeHandle, { touches: [{ identifier: 1, clientX: 500, clientY: 20 }] })
    fireEvent.touchMove(window, { touches: [{ identifier: 1, clientX: 650, clientY: 20 }] })
    fireEvent.touchEnd(window, { changedTouches: [{ identifier: 1, clientX: 650, clientY: 20 }] })

    await expectWorkspaceGroupSharesSaved(api, groups, [65, 35])
  })
  it('makes every workspace group divider resizable', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await user.click(screen.getByRole('button', { name: /^chats$/i }))
    await screen.findByRole('region', { name: /right workspace tab group/i })
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await screen.findByRole('region', { name: /workspace tab group 2/i })

    const groups = mockWorkspaceGroupContainerRect()

    const handles = screen.getAllByRole('separator', { name: /resize workspace groups/i })
    expect(handles).toHaveLength(2)
    const initialColumns = groups?.style.getPropertyValue('--workspace-group-columns')
    fireEvent.pointerDown(at(handles, 1), { clientX: 666, pointerId: 2 })
    fireEvent.pointerMove(window, { clientX: 766, pointerId: 2 })
    fireEvent.pointerUp(window, { clientX: 766, pointerId: 2 })

    await waitFor(() => expect(groups?.style.getPropertyValue('--workspace-group-columns')).not.toBe(initialColumns))
    expect(document.querySelector('.workspace-group-divider')).not.toBeInTheDocument()
  })
  it('restores saved workspace group widths with the tab layout', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: windowSessionGroupsForTestLayout({
          activeWorkspaceTabId: '',
          activeRightWorkspaceTabIds: ['list:tasks', 'list:people'],
          rightWorkspaceTabGroups: [['list:tasks'], ['list:people']],
          workspaceGroupShares: [30, 70],
          workspacePanels: [
            { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
            { id: 'list:people', vaultId: 'vault_test', type: 'list', section: 'people' },
          ],
        }) },
    }))
    await renderBootedApp()

    await findTabRestoreNotice()
    const groups = document.querySelector<HTMLElement>('.workspace-tab-groups')

    expect(groups).toHaveStyle({ '--workspace-group-columns': 'minmax(0, 30fr) minmax(0, 70fr)' })
    await waitFor(() => expect(api.saveWindowTabLayout).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'window_1',
      layout: expect.objectContaining({
        workspaceGroupShares: [30, 70],
      }),
    })))
    expect(api.writeAppSettings).not.toHaveBeenCalledWith(expect.objectContaining({ windows: expect.anything() }))
  })
})

