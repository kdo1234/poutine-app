import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WorkspaceTabs, type WorkspaceTabsDeps } from './WorkspaceTabs'
import { DeviceClassContext } from '../app/deviceClassContext'
import ratchets from '../../config/principle-ratchets.json' with { type: 'json' }
import { tablistNonTabChildren, unresolvedTabControls } from '../test/a11yAudit'
import { MenuActionRegistryProvider } from '../menu/menuActionRegistry'
import { closeManySpy } from '../app/panelActions.testkit'
import { createMenuActionRegistry, type MenuActionRegistry } from '../menu/menuActionRegistryModel'
import { menuItemLabel, menuRegistryYaml } from '../menu/menuRegistryYaml.testkit'

const deviceClassMock = vi.hoisted(() => ({ current: 'iphone' }))
const resizeObserverCallbacks: Array<() => void> = []
const resizeObserverTargets: Array<{ callback: () => void; target: Element }> = []

vi.mock('../app/deviceClass', () => ({
  getDeviceClass: () => deviceClassMock.current,
  isDesktopDeviceClass: (deviceClass: string) => deviceClass === 'mac' || deviceClass === 'windows' || deviceClass === 'linux',
  isIPadDeviceClass: (deviceClass: string) => deviceClass === 'ipad',
  isPhoneDeviceClass: (deviceClass: string) => deviceClass === 'iphone',
  isMacDeviceClass: (deviceClass: string) => deviceClass === 'mac',
  isWindowsDeviceClass: (deviceClass: string) => deviceClass === 'windows',
  isLinuxDeviceClass: (deviceClass: string) => deviceClass === 'linux',
  isMobileDeviceClass: (deviceClass: string) => deviceClass === 'ipad' || deviceClass === 'iphone',
}))

vi.mock('../platform/iosNativeChrome', () => ({
  isNativeIPhone: () => false,
}))

vi.mock('./WorkspacePanelOutlet', () => ({
  WorkspacePanelOutlet: ({ panel }: { panel: { id?: string; type: string } }) => (
    <section aria-label={panel.type === 'welcome' ? 'Welcome' : 'Panel'}>
      {panel.id ? <span>{panel.id}</span> : null}
      {panel.id === 'task:one' ? <input aria-label="Task name" /> : null}
    </section>
  ),
}))

class ResizeObserverMock {
  callback: () => void

  constructor(callback: () => void) {
    this.callback = callback
    resizeObserverCallbacks.push(callback)
  }

  observe(target: Element) {
    resizeObserverTargets.push({ callback: this.callback, target })
  }

  disconnect() {
    for (let index = resizeObserverTargets.length - 1; index >= 0; index--) {
      if (resizeObserverTargets[index]?.callback === this.callback) resizeObserverTargets.splice(index, 1)
    }
  }
}

function setElementSize(element: HTMLElement, sizes: { clientWidth?: number; scrollWidth?: number; scrollLeft?: number }) {
  if (typeof sizes.clientWidth === 'number') {
    Object.defineProperty(element, 'clientWidth', { configurable: true, value: sizes.clientWidth })
  }
  if (typeof sizes.scrollWidth === 'number') {
    Object.defineProperty(element, 'scrollWidth', { configurable: true, value: sizes.scrollWidth })
  }
  if (typeof sizes.scrollLeft === 'number') {
    let scrollLeft = sizes.scrollLeft
    Object.defineProperty(element, 'scrollLeft', {
      configurable: true,
      get: () => scrollLeft,
      set: (value) => { scrollLeft = value },
    })
  }
}

function refreshResizeObservers() {
  act(() => {
    for (const callback of resizeObserverCallbacks) callback()
  })
}

async function flushAnimationFrames() {
  await act(async () => {
    await new Promise((resolve) => window.requestAnimationFrame(() => {
      window.requestAnimationFrame(resolve)
    }))
  })
}

function touchPoint(identifier: number, clientX: number, clientY: number) {
  return { identifier, clientX, clientY }
}

const defaultListPanels = [
  { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
  { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
  { id: 'list:people', vaultId: 'vault_test', type: 'list', section: 'people' },
] satisfies WorkspaceTabsDeps['workspacePanels']

function defaultListPanelTitle(panel: WorkspaceTabsDeps['workspacePanels'][number]) {
  if (panel.id === 'list:projects') return 'Projects'
  if (panel.id === 'list:people') return 'People'
  return 'Tasks'
}

function renderDefaultWorkspaceTabs(overrides: Partial<WorkspaceTabsDeps> = {}) {
  return renderWorkspaceTabs({
    activeWorkspaceTabId: 'list:tasks',
    workspacePanels: defaultListPanels,
    workspacePanelTitle: defaultListPanelTitle,
    ...overrides,
  })
}

function workspaceTab(name: string): HTMLElement {
  return screen.getByRole('tab', { name }).closest('.workspace-tab') as HTMLElement
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    width,
    height,
    top,
    right: left + width,
    bottom: top + height,
    left,
    toJSON: () => ({}),
  } as DOMRect
}

function mockRect(element: Element, left: number, top: number, width: number, height: number) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(rect(left, top, width, height))
}

function mockElementFromPoint(element: Element) {
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: vi.fn(() => element),
  })
}

function lastWorkspacePanelIds(
  setWorkspacePanels: ReturnType<typeof vi.fn>,
  panels: WorkspaceTabsDeps['workspacePanels'] = defaultListPanels,
) {
  const action = setWorkspacePanels.mock.calls.at(-1)?.[0] as typeof panels | ((current: typeof panels) => typeof panels)
  const nextPanels = typeof action === 'function' ? action(panels) : action
  return nextPanels.map((panel) => panel.id)
}

function deps(overrides: Partial<WorkspaceTabsDeps> = {}): WorkspaceTabsDeps {
  return {
    focusedWorkspacePanelId: '',
    activeRightWorkspaceTabIds: [],
    activeWorkspaceTabId: '',
    workspacePanels: [],
    rightWorkspaceTabGroups: [],
    workspaceGroupShares: [],
    workspaceSplitPercent: 50,
    draggedWorkspaceTabId: '',
    tabDropPreviewGroup: '',
    expandedWorkspacePanelId: '',
    workspaceTabContextMenu: null,
    setRightWorkspaceTabGroups: vi.fn(),
    setWorkspacePanels: vi.fn(),
    setActiveWorkspaceTabId: vi.fn(),
    setActiveRightWorkspaceTabIds: vi.fn(),
    setWorkspaceTabContextMenu: vi.fn(),
    setDraggedWorkspaceTabId: vi.fn(),
    setTabDropPreviewGroup: vi.fn(),
    setExpandedWorkspacePanelId: vi.fn(),
    setFocusedWorkspacePanelId: vi.fn(),
    setActiveWorkspaceSection: vi.fn(),
    setObjectContextMenu: vi.fn(),
    workspaceTabsRef: { current: null },
    workspaceTabGroupsRef: { current: null },
    workspaceTabPointerDragRef: { current: null },
    suppressNextTabClickRef: { current: '' },
    workspacePanelTitle: () => '',
    workspacePanelTooltip: () => '',
    workspacePanelIcon: () => null,
    panelActions: closeManySpy().navActions,
    workspacePanelOutletDeps: {} as WorkspaceTabsDeps['workspacePanelOutletDeps'],
    beginWorkspaceSplitResize: vi.fn(),
    beginWorkspaceSplitMouseResize: vi.fn(),
    beginWorkspaceSplitTouchResize: vi.fn(),
    hydrateTaskEvalPanel: vi.fn(),
    ...overrides,
  }
}

function renderWorkspaceTabs(overrides: Partial<WorkspaceTabsDeps> = {}, registry: MenuActionRegistry = createMenuActionRegistry()) {
  return render(
    <DeviceClassContext.Provider value={deviceClassMock.current as 'mac' | 'ipad' | 'iphone'}>
      <MenuActionRegistryProvider registry={registry}>
        <WorkspaceTabs deps={deps(overrides)} />
      </MenuActionRegistryProvider>
    </DeviceClassContext.Provider>,
  )
}

describe('WorkspaceTabs iPhone startup states', () => {
  beforeEach(() => {
    deviceClassMock.current = 'iphone'
    resizeObserverCallbacks.length = 0
    vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  })

  it('shows an empty workspace when the iPhone workspace has no active tabs', () => {
    renderWorkspaceTabs()

    expect(screen.getByRole('region', { name: 'Workspace empty' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Welcome' })).not.toBeInTheDocument()
  })

  it('does not render fallback welcome contents after the welcome tab is closed on iPhone', () => {
    const { rerender } = render(
      <DeviceClassContext.Provider value="iphone">
        <WorkspaceTabs deps={deps({
          activeWorkspaceTabId: 'welcome',
          workspacePanels: [{ id: 'welcome', vaultId: 'vault_test', type: 'welcome' }],
        })} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByRole('region', { name: 'Welcome' })).toBeInTheDocument()

    rerender(
      <DeviceClassContext.Provider value="iphone">
        <WorkspaceTabs deps={deps({
          activeWorkspaceTabId: '',
          workspacePanels: [],
        })} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByRole('region', { name: 'Workspace empty' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Welcome' })).not.toBeInTheDocument()
  })

  it('renders the phone navigation active panel over stale desktop active tab state', () => {
    renderWorkspaceTabs({
      activeWorkspaceTabId: 'list:tasks',
      activePhonePanelId: 'list:projects',
      workspacePanels: [
        { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
        { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
      ],
      workspacePanelTitle: (panel) => panel.id === 'list:projects' ? 'Projects' : 'Tasks',
    })

    expect(screen.getByText('list:projects')).toBeInTheDocument()
    expect(screen.queryByText('list:tasks')).not.toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Projects')
  })

  it('makes the phone panel root a focus target so an open can move keyboard focus into it', () => {
    renderWorkspaceTabs({
      activePhonePanelId: 'list:projects',
      workspacePanels: [{ id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' }],
      workspacePanelTitle: () => 'Projects',
    })
    const root = document.querySelector<HTMLElement>('.workspace-tab-panel[data-panel-id="list:projects"]')
    expect(root).toHaveAttribute('tabindex', '-1')
    root?.focus()
    expect(document.activeElement).toBe(root)
  })

  it('puts a panel without its own actions in the shared phone header anchor', () => {
    ;(globalThis as { Capacitor?: { isNativePlatform: () => boolean } }).Capacitor = { isNativePlatform: () => true }
    renderWorkspaceTabs({
      activePhonePanelId: 'list:tasks',
      activeWorkspaceTabId: 'list:tasks',
      workspacePanels: [{ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' }],
    })

    expect(document.querySelector('.native-panel-overflow-anchor')).toBeInTheDocument()
    expect(document.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(document.querySelector('.shared-panel-header')).toBeNull()
    expect(document.querySelector('.phone-title-row')).toBeNull()
    delete (globalThis as { Capacitor?: unknown }).Capacitor
  })
})

describe('WorkspaceTabs desktop tab activation', () => {
  beforeEach(() => {
    deviceClassMock.current = 'mac'
    resizeObserverCallbacks.length = 0
    vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  })

  it('keeps each tablist to tabs, with every tab controlling a labelled tabpanel (A11-1, ratchet tablist-non-tab-children)', () => {
    const { navActions: panelActions, closeMany } = closeManySpy()
    const { container } = renderDefaultWorkspaceTabs({ rightWorkspaceTabGroups: [['list:people']], activeRightWorkspaceTabIds: ['list:people'], panelActions })
    expect(tablistNonTabChildren(container)).toBeLessThanOrEqual(ratchets['tablist-non-tab-children'])
    expect(tablistNonTabChildren(container)).toBe(0)
    expect(unresolvedTabControls(container)).toBe(0)
    const tasks = screen.getByRole('tab', { name: 'Tasks' })
    const panel = document.getElementById(tasks.getAttribute('aria-controls') ?? '')
    expect(panel).toHaveAttribute('role', 'tabpanel')
    expect(panel).toHaveAttribute('aria-labelledby', tasks.id)
    expect(tasks.id).toBe('workspace-tab-list:tasks')
    const tabpanels = screen.getAllByRole('tabpanel')
    expect(tabpanels).toHaveLength(2)
    expect(tabpanels.map((tabpanel) => within(tabpanel).getAllByRole('heading', { level: 1 }).map((heading) => heading.textContent))).toEqual([['Tasks'], ['People']])

    // The close button is outside the tablist and out of the Tab order, still clickable; Delete closes the focused tab.
    const close = screen.getByRole('button', { name: 'Close tab Tasks' })
    expect(close.closest('[role="tablist"]')).toBeNull()
    expect(close).toHaveAttribute('tabindex', '-1')
    fireEvent.click(close)
    expect(closeMany).toHaveBeenLastCalledWith(['list:tasks'])
    fireEvent.keyDown(screen.getByRole('tab', { name: 'People' }), { key: 'Delete' })
    expect(closeMany).toHaveBeenLastCalledWith(['list:people'])
  })

  it('moves a tab\'s close button when only that tab resizes (its title changed), without a strip resize or re-render', () => {
    renderDefaultWorkspaceTabs({ rightWorkspaceTabGroups: [['list:people']], activeRightWorkspaceTabIds: ['list:people'] })
    const tasks = workspaceTab('Tasks')
    const close = screen.getByRole('button', { name: 'Close tab Tasks' })
    mockRect(tasks, 0, 0, 90, 34)
    const watchers = resizeObserverTargets.filter((entry) => entry.target === tasks)
    expect(watchers.length).toBeGreaterThan(0)
    act(() => { for (const watcher of watchers) watcher.callback() })
    expect(close.style.left).toContain('90px')
  })

  it('renders the registry tab surface: registered actions in registry order, each with its one registry label (M1)', async () => {
    const user = userEvent.setup()
    const onDone = vi.fn()
    const registry = createMenuActionRegistry()
    for (const id of ['expand', 'rename', 'raw', 'close']) registry.register(id, () => ({ run: vi.fn() }))
    registry.register('done', () => ({ run: onDone }))
    const panels: WorkspaceTabsDeps['workspacePanels'] = [
      { id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'one' },
    ]
    renderWorkspaceTabs({
      activeWorkspaceTabId: 'task:one',
      workspacePanels: panels,
      workspaceTabContextMenu: { tabId: 'task:one', group: 'left', x: 12, y: 12 },
      workspacePanelTitle: () => 'Task one',
    }, registry)

    // Gate (M1): every row is a registry id of the tab surface, in the surface's order, with the
    // registry's label (read from the YAML at test time, HUB4).
    const { surfaceIds, labelFor } = menuRegistryYaml()
    const rows = screen.getAllByRole('menuitem').map((item) => ({ id: item.getAttribute('data-action-id') ?? '', label: menuItemLabel(item) }))
    const tabIds = surfaceIds('tab')
    expect(rows.map((row) => row.id)).toEqual(tabIds.filter((id) => rows.some((row) => row.id === id)))
    for (const row of rows) expect(row.label).toBe(labelFor(row.id))
    expect(rows.map((row) => row.label).slice(0, 5)).toEqual(['Expand panel', 'Rename', 'Done', 'Raw file', 'Move to new group'])
    await user.click(screen.getByRole('menuitem', { name: /^done$/i }))

    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('closes tabs from the tab menu through the one tab-closing owner (UI-2)', async () => {
    const user = userEvent.setup()
    const { navActions, closeMany } = closeManySpy()
    const setWorkspacePanels = vi.fn()
    const panels: WorkspaceTabsDeps['workspacePanels'] = [
      { id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' },
      { id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'one' },
      { id: 'task:two', vaultId: 'vault_test', type: 'task', taskId: 'two' },
    ]
    renderWorkspaceTabs({
      activeWorkspaceTabId: 'person:',
      workspacePanels: panels,
      workspaceTabContextMenu: { tabId: 'person:', group: 'left', x: 12, y: 12 },
      workspacePanelTitle: (panel) => panel.id === 'person:' ? 'New person' : panel.id,
      panelActions: navActions,
      setWorkspacePanels,
    })

    await user.click(screen.getByRole('menuitem', { name: /close other tabs/i }))

    expect(closeMany).toHaveBeenCalledWith(['task:one', 'task:two'])
    // The owner lays the tabs out; the tab strip never closes panels itself.
    expect(setWorkspacePanels).not.toHaveBeenCalled()
  })

  it('lets quick iPad horizontal pans over tab headers slide the tab strip without reordering', () => {
    deviceClassMock.current = 'ipad'
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    const setWorkspacePanels = vi.fn()
    renderDefaultWorkspaceTabs({ setWorkspacePanels })

    const projectsTab = workspaceTab('Projects')
    fireEvent.touchStart(projectsTab, { touches: [touchPoint(1, 180, 20)] })
    fireEvent.touchMove(window, { touches: [touchPoint(1, 110, 20)] })
    fireEvent.touchEnd(window, { changedTouches: [touchPoint(1, 110, 20)] })

    expect(setWorkspacePanels).not.toHaveBeenCalled()
    expect(document.querySelector('.workspace-tabs')).not.toHaveClass('is-dragging-tabs')
    now.mockRestore()
  })

  it('reorders iPad tabs after holding then dragging a tab header', () => {
    deviceClassMock.current = 'ipad'
    let now = 0
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const setWorkspacePanels = vi.fn()
    renderDefaultWorkspaceTabs({ setWorkspacePanels })

    const tasksTab = workspaceTab('Tasks')
    const projectsTab = workspaceTab('Projects')
    mockRect(tasksTab, 0, 0, 120, 34)
    mockElementFromPoint(tasksTab)

    fireEvent.touchStart(projectsTab, { touches: [touchPoint(1, 180, 20)] })
    now = 240
    fireEvent.touchMove(window, { touches: [touchPoint(1, 20, 20)] })
    expect(tasksTab).toHaveClass('drop-insert-before')
    fireEvent.touchEnd(window, { changedTouches: [touchPoint(1, 20, 20)] })

    expect(lastWorkspacePanelIds(setWorkspacePanels)).toEqual(['list:projects', 'list:tasks', 'list:people'])
    nowSpy.mockRestore()
  })

  it('does not open the iPad tab context menu after a held tab starts dragging', () => {
    deviceClassMock.current = 'ipad'
    vi.useFakeTimers()
    try {
      const setWorkspacePanels = vi.fn()
      const setWorkspaceTabContextMenu = vi.fn()
      renderDefaultWorkspaceTabs({ setWorkspacePanels, setWorkspaceTabContextMenu })

      const tasksTab = workspaceTab('Tasks')
      const projectsTab = workspaceTab('Projects')
      mockRect(tasksTab, 0, 0, 120, 34)
      mockElementFromPoint(tasksTab)

      fireEvent.touchStart(projectsTab, { touches: [touchPoint(1, 180, 20)] })
      act(() => { vi.advanceTimersByTime(240) })
      fireEvent.touchMove(window, { touches: [touchPoint(1, 20, 20)] })
      act(() => { vi.advanceTimersByTime(700) })
      fireEvent.touchEnd(window, { changedTouches: [touchPoint(1, 20, 20)] })

      expect(setWorkspaceTabContextMenu.mock.calls.some(([value]) => Boolean(value))).toBe(false)
      expect(setWorkspacePanels).toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('marks an iPad tab as drag-armed after the hold threshold', () => {
    deviceClassMock.current = 'ipad'
    vi.useFakeTimers()
    try {
      const panels: WorkspaceTabsDeps['workspacePanels'] = [
        { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
        { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
      ]
      renderWorkspaceTabs({
        activeWorkspaceTabId: 'list:tasks',
        workspacePanels: panels,
        workspacePanelTitle: (panel) => panel.id === 'list:projects' ? 'Projects' : 'Tasks',
      })

      const projectsTab = screen.getByRole('tab', { name: 'Projects' }).closest('.workspace-tab') as HTMLElement
      fireEvent.touchStart(projectsTab, { touches: [touchPoint(1, 180, 20)] })
      act(() => { vi.advanceTimersByTime(180) })

      expect(projectsTab).toHaveClass('touch-drag-armed')

      fireEvent.touchEnd(window, { changedTouches: [touchPoint(1, 180, 20)] })
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('shows an insertion marker when an iPad tab is dragged past the last tab', () => {
    deviceClassMock.current = 'ipad'
    let now = 0
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    renderDefaultWorkspaceTabs()

    const group = screen.getByRole('region', { name: 'Left workspace tab group' })
    const tasksTab = workspaceTab('Tasks')
    const projectsTab = workspaceTab('Projects')
    const peopleTab = workspaceTab('People')
    mockRect(group, 0, 0, 520, 420)
    mockRect(tasksTab, 0, 0, 120, 34)
    mockRect(projectsTab, 124, 0, 120, 34)
    mockRect(peopleTab, 248, 0, 120, 34)

    fireEvent.touchStart(tasksTab, { touches: [touchPoint(1, 20, 20)] })
    now = 240
    fireEvent.touchMove(window, { touches: [touchPoint(1, 430, 20)] })

    expect(peopleTab).toHaveClass('drop-insert-after')

    fireEvent.touchEnd(window, { changedTouches: [touchPoint(1, 430, 20)] })
    nowSpy.mockRestore()
  })

  it('switches to the adjacent tab in an iPad group when swiping the panel body', () => {
    deviceClassMock.current = 'ipad'
    const setActiveWorkspaceTabId = vi.fn()
    const setFocusedWorkspacePanelId = vi.fn()
    const hydrateTaskEvalPanel = vi.fn()
    renderDefaultWorkspaceTabs({
      setActiveWorkspaceTabId,
      setFocusedWorkspacePanelId,
      hydrateTaskEvalPanel,
    })

    const panel = document.querySelector('.workspace-tab-panel') as HTMLElement
    fireEvent.touchStart(panel, { touches: [touchPoint(1, 500, 220)] })
    fireEvent.touchMove(panel, { touches: [touchPoint(1, 410, 224)] })
    fireEvent.touchEnd(window, { changedTouches: [touchPoint(1, 410, 224)] })

    expect(setFocusedWorkspacePanelId).toHaveBeenCalledWith('list:projects')
    expect(setActiveWorkspaceTabId).toHaveBeenCalledWith('list:projects')
    expect(hydrateTaskEvalPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'list:projects' }))
  })

  it('overlays workspace group resizers without inserting layout gutter columns', () => {
    const panels: WorkspaceTabsDeps['workspacePanels'] = [
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      { id: 'list:people', vaultId: 'vault_test', type: 'list', section: 'people' },
    ]
    render(<WorkspaceTabs deps={deps({
      activeWorkspaceTabId: 'list:tasks',
      activeRightWorkspaceTabIds: ['list:people'],
      rightWorkspaceTabGroups: [['list:people']],
      workspaceGroupShares: [60, 40],
      workspacePanels: panels,
      workspacePanelTitle: (panel) => panel.id === 'list:people' ? 'People' : 'Tasks',
    })} />)

    const tabGroups = document.querySelector('.workspace-tab-groups') as HTMLElement
    const separator = screen.getByRole('separator', { name: 'Resize workspace groups 1 and 2' })

    expect(tabGroups.style.getPropertyValue('--workspace-group-columns')).toBe('minmax(0, 60fr) minmax(0, 40fr)')
    expect(tabGroups.style.getPropertyValue('--workspace-group-columns')).not.toContain('--workspace-group-resizer-width')
    expect(separator).toHaveStyle({ '--workspace-group-resizer-position': '60%' })
  })

  it('activates an inactive tab on pointer-down so covered click events cannot leave it behind', () => {
    const setActiveWorkspaceTabId = vi.fn()
    const setFocusedWorkspacePanelId = vi.fn()
    const hydrateTaskEvalPanel = vi.fn()
    render(<WorkspaceTabs deps={deps({
      activeWorkspaceTabId: 'list:tasks',
      workspacePanels: [
        { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
        { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
      ],
      workspacePanelTitle: (panel) => panel.id === 'list:projects' ? 'Projects' : 'Tasks',
      setActiveWorkspaceTabId,
      setFocusedWorkspacePanelId,
      hydrateTaskEvalPanel,
    })} />)

    fireEvent.pointerDown(screen.getByRole('tab', { name: 'Projects' }), {
      button: 0,
      isPrimary: true,
      pointerId: 1,
    })

    expect(setFocusedWorkspacePanelId).toHaveBeenCalledWith('list:projects')
    expect(setActiveWorkspaceTabId).toHaveBeenCalledWith('list:projects')
    expect(hydrateTaskEvalPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'list:projects' }))
  })

  it('does not update focused panel during pointer capture when tapping a text input', () => {
    const setFocusedWorkspacePanelId = vi.fn()
    render(<WorkspaceTabs deps={deps({
      activeWorkspaceTabId: 'task:one',
      focusedWorkspacePanelId: 'task:one',
      workspacePanels: [{ id: 'task:one', vaultId: 'vault_test', type: 'task', taskId: 'one' }],
      workspacePanelTitle: () => 'Task',
      setFocusedWorkspacePanelId,
    })} />)

    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Task name' }), {
      button: 0,
      isPrimary: true,
      pointerId: 1,
    })

    expect(setFocusedWorkspacePanelId).not.toHaveBeenCalled()
  })

  it('reorders left-group tabs by dragging a tab before another tab header', () => {
    const setWorkspacePanels = vi.fn()
    renderDefaultWorkspaceTabs({ setWorkspacePanels })

    const tasksTab = workspaceTab('Tasks')
    const projectsTab = workspaceTab('Projects')
    mockRect(tasksTab, 0, 0, 120, 34)
    mockElementFromPoint(tasksTab)

    fireEvent.pointerDown(projectsTab, { button: 0, isPrimary: true, clientX: 180, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 20, clientY: 20, pointerId: 1 })
    fireEvent.pointerUp(window, { clientX: 20, clientY: 20, pointerId: 1 })

    expect(lastWorkspacePanelIds(setWorkspacePanels)).toEqual(['list:projects', 'list:tasks', 'list:people'])
  })

  it('reorders left-group tabs with the desktop mouse drag path', () => {
    const setWorkspacePanels = vi.fn()
    renderDefaultWorkspaceTabs({ setWorkspacePanels })

    const tasksTab = workspaceTab('Tasks')
    const projectsTab = workspaceTab('Projects')
    mockRect(tasksTab, 0, 0, 120, 34)
    mockElementFromPoint(tasksTab)

    fireEvent.pointerDown(projectsTab, { button: 0, isPrimary: true, pointerType: 'mouse', clientX: 180, clientY: 20, pointerId: 1 })
    fireEvent.mouseDown(projectsTab, { button: 0, clientX: 180, clientY: 20 })
    fireEvent.mouseMove(window, { clientX: 20, clientY: 20 })

    expect(tasksTab).toHaveClass('drop-insert-before')
    expect(screen.getByRole('region', { name: 'Left workspace tab group' })).not.toHaveClass('drop-target')

    fireEvent.mouseUp(window, { clientX: 20, clientY: 20 })

    expect(lastWorkspacePanelIds(setWorkspacePanels)).toEqual(['list:projects', 'list:tasks', 'list:people'])
  })

  it('reorders a tab after another tab in the same left group using insertion positions', () => {
    const setWorkspacePanels = vi.fn()
    renderDefaultWorkspaceTabs({ setWorkspacePanels })

    const tasksTab = workspaceTab('Tasks')
    const peopleTab = workspaceTab('People')
    const group = screen.getByRole('region', { name: 'Left workspace tab group' })
    mockRect(group, 0, 0, 480, 400)
    mockRect(tasksTab, 0, 0, 120, 34)
    mockRect(peopleTab, 240, 0, 120, 34)

    fireEvent.pointerDown(tasksTab, { button: 0, isPrimary: true, pointerType: 'mouse', clientX: 20, clientY: 20, pointerId: 1 })
    fireEvent.mouseDown(tasksTab, { button: 0, clientX: 20, clientY: 20 })
    fireEvent.mouseMove(window, { clientX: 350, clientY: 20 })
    fireEvent.mouseUp(window, { clientX: 350, clientY: 20 })

    expect(lastWorkspacePanelIds(setWorkspacePanels)).toEqual(['list:projects', 'list:people', 'list:tasks'])
  })

  it('shows the insertion marker at the left edge when the target insertion point is scrolled offscreen', () => {
    renderDefaultWorkspaceTabs()

    const group = screen.getByRole('region', { name: 'Left workspace tab group' })
    const tabList = screen.getByRole('tablist', { name: 'Left workspace tabs' })
    const tasksTab = workspaceTab('Tasks')
    const projectsTab = workspaceTab('Projects')
    mockRect(group, 0, 0, 240, 400)
    mockRect(tabList, 0, 0, 200, 34)
    mockRect(tasksTab, -40, 0, 120, 34)
    mockRect(projectsTab, 84, 0, 120, 34)

    fireEvent.pointerDown(projectsTab, { button: 0, isPrimary: true, pointerType: 'mouse', clientX: 140, clientY: 20, pointerId: 1 })
    fireEvent.mouseDown(projectsTab, { button: 0, clientX: 140, clientY: 20 })
    fireEvent.mouseMove(window, { clientX: 10, clientY: 20 })

    expect(group).toHaveClass('drop-insert-edge-left')
    expect(tasksTab).not.toHaveClass('drop-insert-before')

    fireEvent.mouseUp(window, { clientX: 10, clientY: 20 })
  })

  it('shows the insertion marker at the right edge when the target insertion point is scrolled offscreen', () => {
    renderDefaultWorkspaceTabs()

    const group = screen.getByRole('region', { name: 'Left workspace tab group' })
    const tabList = screen.getByRole('tablist', { name: 'Left workspace tabs' })
    const tasksTab = workspaceTab('Tasks')
    const projectsTab = workspaceTab('Projects')
    const peopleTab = workspaceTab('People')
    mockRect(group, 0, 0, 240, 400)
    mockRect(tabList, 0, 0, 200, 34)
    mockRect(tasksTab, 0, 0, 120, 34)
    mockRect(projectsTab, 124, 0, 120, 34)
    mockRect(peopleTab, 248, 0, 120, 34)

    fireEvent.pointerDown(tasksTab, { button: 0, isPrimary: true, pointerType: 'mouse', clientX: 20, clientY: 20, pointerId: 1 })
    fireEvent.mouseDown(tasksTab, { button: 0, clientX: 20, clientY: 20 })
    fireEvent.mouseMove(window, { clientX: 190, clientY: 20 })

    expect(group).toHaveClass('drop-insert-edge-right')
    expect(peopleTab).not.toHaveClass('drop-insert-before')

    fireEvent.mouseUp(window, { clientX: 190, clientY: 20 })
  })

  it('moves a left tab before a tab in the right group with the desktop mouse drag path', () => {
    const setRightWorkspaceTabGroups = vi.fn()
    renderDefaultWorkspaceTabs({
      activeRightWorkspaceTabIds: ['list:people'],
      rightWorkspaceTabGroups: [['list:people']],
      setRightWorkspaceTabGroups,
    })

    const projectsTab = workspaceTab('Projects')
    const peopleTab = workspaceTab('People')
    mockRect(peopleTab, 500, 0, 120, 34)
    mockElementFromPoint(peopleTab)

    fireEvent.pointerDown(projectsTab, { button: 0, isPrimary: true, pointerType: 'mouse', clientX: 180, clientY: 20, pointerId: 1 })
    fireEvent.mouseDown(projectsTab, { button: 0, clientX: 180, clientY: 20 })
    fireEvent.mouseMove(window, { clientX: 520, clientY: 20 })
    fireEvent.mouseUp(window, { clientX: 520, clientY: 20 })

    expect(setRightWorkspaceTabGroups.mock.calls.at(-1)?.[0]).toEqual([['list:projects', 'list:people']])
  })

  it('keeps pointer dragging active when browsers also dispatch mousedown for the tab header', () => {
    const setWorkspacePanels = vi.fn()
    renderDefaultWorkspaceTabs({ setWorkspacePanels })

    const tasksTab = workspaceTab('Tasks')
    const projectsTab = workspaceTab('Projects')
    mockRect(tasksTab, 0, 0, 120, 34)
    mockElementFromPoint(tasksTab)

    fireEvent.pointerDown(projectsTab, { button: 0, isPrimary: true, clientX: 180, clientY: 20, pointerId: 1 })
    fireEvent.mouseDown(projectsTab, { button: 0, clientX: 180, clientY: 20 })
    fireEvent.pointerMove(window, { clientX: 20, clientY: 20, pointerId: 1 })
    fireEvent.pointerUp(window, { clientX: 20, clientY: 20, pointerId: 1 })

    expect(lastWorkspacePanelIds(setWorkspacePanels)).toEqual(['list:projects', 'list:tasks', 'list:people'])
  })

  it('reorders right-group tabs by dragging a tab after another tab header', () => {
    const setRightWorkspaceTabGroups = vi.fn()
    const rightGroups = [['list:tasks', 'list:projects', 'list:people']]
    renderDefaultWorkspaceTabs({
      activeRightWorkspaceTabIds: ['list:tasks'],
      rightWorkspaceTabGroups: rightGroups,
      setRightWorkspaceTabGroups,
    })

    const projectsTab = workspaceTab('Projects')
    const peopleTab = workspaceTab('People')
    mockRect(peopleTab, 240, 0, 120, 34)
    mockElementFromPoint(peopleTab)

    fireEvent.pointerDown(projectsTab, { button: 0, isPrimary: true, clientX: 180, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 340, clientY: 20, pointerId: 1 })

    expect(peopleTab).toHaveClass('drop-insert-after')
    expect(screen.getByRole('region', { name: 'Right workspace tab group' })).not.toHaveClass('drop-target')

    fireEvent.pointerUp(window, { clientX: 340, clientY: 20, pointerId: 1 })

    expect(setRightWorkspaceTabGroups.mock.calls.at(-1)?.[0]).toEqual([['list:tasks', 'list:people', 'list:projects']])
  })

  it('shows a draggable tab-header scrollbar when tabs overflow and uses it to scroll the header', () => {
    renderDefaultWorkspaceTabs()

    const tabList = screen.getByRole('tablist', { name: 'Left workspace tabs' })
    setElementSize(tabList, { clientWidth: 200, scrollWidth: 600, scrollLeft: 0 })
    refreshResizeObservers()

    const scrollbar = screen.getByRole('scrollbar', { name: 'Left workspace tabs scroll' })
    setElementSize(scrollbar, { clientWidth: 100 })
    mockRect(scrollbar, 0, 0, 100, 8)
    refreshResizeObservers()

    expect(scrollbar).toBeInTheDocument()
    expect(scrollbar).toHaveAttribute('aria-valuemax', '400')

    const thumb = scrollbar.querySelector('.workspace-tab-scrollbar-thumb') as HTMLElement
    fireEvent.pointerDown(thumb, { button: 0, pointerId: 1, clientX: 10 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 50 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 50 })

    expect(tabList.scrollLeft).toBeGreaterThan(0)
  })

  it('measures tab overflow when hovering a tab so the header scrollbar appears without focusing a tab', async () => {
    renderDefaultWorkspaceTabs()

    const tabList = screen.getByRole('tablist', { name: 'Left workspace tabs' })
    setElementSize(tabList, { clientWidth: 200, scrollWidth: 600, scrollLeft: 0 })
    expect(screen.queryByRole('scrollbar', { name: 'Left workspace tabs scroll' })).not.toBeInTheDocument()

    fireEvent.pointerEnter(screen.getByRole('tab', { name: 'Projects' }))
    await flushAnimationFrames()

    expect(screen.getByRole('scrollbar', { name: 'Left workspace tabs scroll' })).toBeInTheDocument()
  })
})
