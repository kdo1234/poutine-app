import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Brain, GitCommitVertical } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import { PhoneNavigationShell } from './PhoneNavigationShell'
import { vaultActionSpies } from '../test/vaultActions.testkit'
import { mobileNavigationItems } from '../app/mobileNavigationRegistry'
import { iconForSidebarName, type SidebarIconName } from '../app/sidebarRegistry'

vi.mock('../app/buildInfo', async () => {
  const actual = await vi.importActual<typeof import('../app/buildInfo')>('../app/buildInfo')
  return {
    ...actual,
    buildInfo: {
      mode: 'dev-bundled',
      gitSha: '1234567890abcdef',
      gitBranch: 'poutine_1',
      builtAt: '2026-06-14T08:00:00.000Z',
      serverUrl: '',
    },
  }
})

const vaultSettingsState = vi.hoisted(() => ({ workspaceReady: true }))

vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({
  useVaultSettings: () => ({
    vaultPath: '/vault',
    workspaceReady: vaultSettingsState.workspaceReady,
  }),
}))

vi.mock('../app/contexts/WorkspaceContextHooks', () => ({
  useWorkspace: () => ({
    reindexStatus: { phase: 'idle', label: 'Indexed' },
  }),
}))

type PhoneNavigationProps = Parameters<typeof PhoneNavigationShell>[0]

const defaultPhoneNavigationItems: PhoneNavigationProps['items'] = [
  {
    id: 'modelInfo',
    kind: 'utility',
    label: 'Models',
    iconName: 'brain',
    activeKey: 'model-info',
    action: { type: 'open-utility', utility: 'model-info' },
  },
  {
    id: 'history',
    kind: 'utility',
    label: 'History',
    iconName: 'git-commit-vertical',
    activeKey: 'history',
    action: { type: 'open-utility', utility: 'history' },
  },
  {
    id: 'settings',
    kind: 'utility',
    label: 'Settings',
    iconName: 'settings',
    activeKey: 'settings',
    action: { type: 'open-utility', utility: 'settings' },
  },
  {
    id: 'alerts',
    kind: 'toggle',
    label: 'Alerts',
    iconName: 'bell',
    activeKey: 'alerts',
    action: { type: 'toggle-alerts' },
  },
]

const defaultVisibleUtilityNavRows: PhoneNavigationProps['visibleUtilityNavRows'] = [
  [
    { view: 'model-info', label: 'Models', icon: <Brain size={16} /> },
    { view: 'history', label: 'History', icon: <GitCommitVertical size={16} /> },
  ],
]

function renderPhoneNavigation(overrides: Partial<PhoneNavigationProps> = {}) {
  return render(<PhoneNavigationShell {...renderPhoneNavigationProps(overrides)} />)
}

function dragDrawer(
  drawer: HTMLElement,
  start: { x: number; y: number },
  end: { x: number; y: number },
  startTarget: HTMLElement = drawer,
) {
  fireEvent.mouseDown(startTarget, { clientX: start.x, clientY: start.y })
  fireEvent.mouseMove(drawer, { clientX: end.x, clientY: end.y })
  fireEvent.mouseUp(drawer, { clientX: end.x, clientY: end.y })
}

function lucideIconClass(container: Element | null) {
  return [...(container?.querySelector('svg')?.classList ?? [])].find((name) => name.startsWith('lucide-') && name !== 'lucide-icon') ?? null
}

describe('PhoneNavigationShell', () => {
  it('uses the same distinct icon as the desktop sidebar for every object list (Routines, Sources are not the task icon)', () => {
    const items = mobileNavigationItems({ advancedMode: true }).filter((item) => item.kind === 'objectList')
    renderPhoneNavigation({ items })
    const phoneIcons = new Map(items.map((item) => [item.label, lucideIconClass(screen.getByRole('button', { name: item.label }))]))
    for (const item of items) {
      const { container } = render(<>{iconForSidebarName(item.iconName as SidebarIconName)}</>)
      expect(phoneIcons.get(item.label), item.label).toBe(lucideIconClass(container))
    }
    const taskIcon = phoneIcons.get('Tasks')
    for (const label of ['Routines', 'Sources']) {
      expect(phoneIcons.get(label), label).toBeTruthy()
      expect(phoneIcons.get(label), label).not.toBe(taskIcon)
    }
  })

  it('shows tabs as the first menu item and opens the tab overview', async () => {
    const user = userEvent.setup()
    const openTabOverview = vi.fn()
    const onClose = vi.fn()
    renderPhoneNavigation({ openTabOverview, onClose })

    const items = screen.getAllByRole('button')
    expect(items[0]).toHaveAccessibleName('Show tabs')

    await user.click(screen.getByRole('button', { name: 'Show tabs' }))

    expect(openTabOverview).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('disables the tabs menu item when no tabs are open', () => {
    renderPhoneNavigation({ tabOverviewDisabled: true })

    expect(screen.getByRole('button', { name: 'Show tabs' })).toBeDisabled()
  })

  it('does not render duplicate utility and toggle links already present in mobile navigation items', () => {
    renderPhoneNavigation()

    expect(screen.getAllByRole('button', { name: 'Models' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'History' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Settings' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /system notifications/i })).toBeNull()
  })

  it('shows build metadata and branch in the phone left navigation footer', () => {
    renderPhoneNavigation()

    const buildBadge = screen.getByText('Dev Bundled · 12345678')
    expect(buildBadge).toHaveClass('window-branch-badge', 'sidebar-branch-badge', 'phone-slide-menu-footer-pill')
    expect(buildBadge).toHaveAttribute('data-tooltip', expect.stringContaining('Build: Dev Bundled · 12345678'))
    expect(buildBadge).toHaveAttribute('data-tooltip', expect.stringContaining('Built: 2026-06-14T08:00:00.000Z'))
    expect(screen.getByText('Branch · poutine_1')).toHaveClass('window-branch-badge', 'sidebar-branch-badge', 'phone-slide-menu-footer-pill', 'phone-slide-menu-footer-branch')
  })

  it('keeps the app mode button separate from refresh', () => {
    const { rerender } = renderPhoneNavigation()

    const advancedButton = screen.getByRole('button', { name: 'Switch to advanced mode' })
    expect(advancedButton).not.toBeDisabled()
    expect(advancedButton.closest('.phone-slide-menu-mode-row')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rebuild Index' })).not.toBeInTheDocument()
    expect(advancedButton.querySelector('.app-mode-icon svg')).toBeInTheDocument()
    expect(advancedButton.querySelector('.app-mode-icon')).not.toHaveTextContent(/A|B/)

    rerender(<PhoneNavigationShell {...renderPhoneNavigationProps({ advancedMode: true })} />)

    expect(screen.getByRole('button', { name: 'Switch to basic mode' })).toHaveClass('phone-slide-menu-icon-button')
    expect(screen.getByRole('button', { name: 'Switch to basic mode' }).querySelector('.app-mode-icon svg')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rebuild Index' })).toBeInTheDocument()
  })

  it('renders advanced workflow icons from the registry', () => {
    renderPhoneNavigation({
      advancedMode: true,
      visibleUtilityNavRows: [
        [
          { view: 'pairs', label: 'Pairs', icon: <span className="sidebar-symbol-icon" data-symbol="◇◇" />, advancedOnly: true },
          { view: 'eval', label: 'Eval', icon: <span className="sidebar-symbol-icon" data-symbol="?" />, advancedOnly: true },
        ],
        [
          { view: 'model-comparison', label: 'Compare', icon: <span className="sidebar-symbol-icon sidebar-compare-vs-icon" data-symbol="V" />, advancedOnly: true },
          { view: 'jobs', label: 'Jobs', icon: <span className="sidebar-symbol-icon" data-symbol="⚡" />, advancedOnly: true },
        ],
      ],
    })

    expect(screen.getByRole('button', { name: 'Pairs' }).querySelector('.sidebar-symbol-icon')).toHaveAttribute('data-symbol', '◇◇')
    expect(screen.getByRole('button', { name: 'Eval' }).querySelector('.sidebar-symbol-icon')).toHaveAttribute('data-symbol', '?')
    expect(screen.getByRole('button', { name: 'Compare' }).querySelector('.sidebar-symbol-icon')).toHaveAttribute('data-symbol', 'V')
    expect(screen.getByRole('button', { name: 'Jobs' }).querySelector('.sidebar-symbol-icon')).toHaveAttribute('data-symbol', '⚡')
  })

  it('runs refresh in place without closing the phone menu', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { navActions, reindex } = vaultActionSpies()
    renderPhoneNavigation({ advancedMode: true, onClose, navActions })

    await user.click(screen.getByRole('button', { name: 'Rebuild Index' }))

    expect(reindex).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Rebuild Index' })).toHaveClass('phone-slide-menu-item-full')
  })

  it('opens the close tabs menu from the phone navigation list', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const openCloseTabsMenu = vi.fn()
    renderPhoneNavigation({ onClose, openCloseTabsMenu })

    await user.click(screen.getByRole('button', { name: 'Close tabs' }))

    expect(openCloseTabsMenu).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps current phone navigation rows accessible without a persistent selected highlight', () => {
    renderPhoneNavigation({
      activeSection: 'tasks',
      items: [
        {
          id: 'tasks',
          kind: 'objectList',
          label: 'Tasks',
          iconName: 'list-todo',
          activeKey: 'tasks',
          action: { type: 'open-list', section: 'tasks' },
        },
      ],
    })

    const tasksButton = screen.getByRole('button', { name: 'Tasks' })
    expect(tasksButton).not.toHaveAttribute('aria-current')
    expect(tasksButton).not.toHaveClass('phone-slide-menu-item-active')
  })

  it('closes from the backdrop', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { container } = renderPhoneNavigation({ onClose })

    const backdrop = container.querySelector('.phone-menu-backdrop')
    expect(backdrop).toBeInTheDocument()
    await user.click(backdrop as Element)

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('swipe-closes the phone drawer when dragged left past the threshold', async () => {
    const onClose = vi.fn()
    renderPhoneNavigation({ onClose })
    const drawer = screen.getByRole('navigation', { name: 'Main navigation' })

    fireEvent.mouseDown(drawer, { clientX: 220, clientY: 80 })
    fireEvent.mouseMove(drawer, { clientX: 130, clientY: 84 })
    await waitFor(() => expect(drawer).toHaveAttribute('data-dragging', 'true'))
    expect(drawer).toHaveStyle({ '--phone-menu-dismiss-offset': '-90px' })
    fireEvent.mouseUp(drawer, { clientX: 130, clientY: 84 })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the phone drawer open when the left drag is below the threshold', () => {
    const onClose = vi.fn()
    renderPhoneNavigation({ onClose })
    const drawer = screen.getByRole('navigation', { name: 'Main navigation' })

    dragDrawer(drawer, { x: 220, y: 80 }, { x: 170, y: 84 })

    expect(onClose).not.toHaveBeenCalled()
    expect(drawer).not.toHaveAttribute('data-dragging')
    expect(drawer.getAttribute('style') ?? '').not.toContain('--phone-menu-dismiss-offset')
  })

  it('does not close the phone drawer for rightward or mostly vertical gestures', () => {
    const onClose = vi.fn()
    renderPhoneNavigation({ onClose })
    const drawer = screen.getByRole('navigation', { name: 'Main navigation' })

    dragDrawer(drawer, { x: 120, y: 80 }, { x: 180, y: 84 })
    dragDrawer(drawer, { x: 220, y: 80 }, { x: 180, y: 150 })

    expect(onClose).not.toHaveBeenCalled()
    expect(drawer).not.toHaveAttribute('data-dragging')
  })

  it('keeps the final swipe offset on the first closed render', async () => {
    const props = renderPhoneNavigationProps({ onClose: vi.fn() })
    const { rerender } = render(<PhoneNavigationShell {...props} />)
    const drawer = screen.getByRole('navigation', { name: 'Main navigation' })

    fireEvent.mouseDown(drawer, { clientX: 220, clientY: 80 })
    fireEvent.mouseMove(drawer, { clientX: 130, clientY: 84 })
    await waitFor(() => expect(drawer).toHaveStyle({ '--phone-menu-dismiss-offset': '-90px' }))
    fireEvent.mouseUp(drawer, { clientX: 130, clientY: 84 })
    rerender(<PhoneNavigationShell {...props} isOpen={false} />)

    expect(drawer).toHaveStyle({ '--phone-menu-dismiss-offset': '-90px' })
  })

  it('suppresses menu item activation after a drag but still allows normal taps', async () => {
    const user = userEvent.setup()
    const onSelectItem = vi.fn()
    renderPhoneNavigation({
      onSelectItem,
      items: [
        {
          id: 'tasks',
          kind: 'objectList',
          label: 'Tasks',
          iconName: 'list-todo',
          activeKey: 'tasks',
          action: { type: 'open-list', section: 'tasks' },
        },
      ],
    })
    const drawer = screen.getByRole('navigation', { name: 'Main navigation' })
    const tasksButton = screen.getByRole('button', { name: 'Tasks' })

    dragDrawer(drawer, { x: 220, y: 80 }, { x: 170, y: 84 }, tasksButton)
    fireEvent.click(tasksButton)

    expect(onSelectItem).not.toHaveBeenCalled()

    await user.click(tasksButton)
    expect(onSelectItem).toHaveBeenCalledTimes(1)
  })
})

describe('PhoneNavigationShell accessibility (UXIPHONE)', () => {
  it('exposes every menu row as a button, not a list item, so VoiceOver announces and activates it', () => {
    renderPhoneNavigation({ items: mobileNavigationItems() })
    for (const name of ['Show tabs', 'Tasks', 'Notes', 'Close tabs', 'Settings', 'Models', 'Switch to advanced mode']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
  })

  it('makes the closed drawer inert so its off-screen buttons cannot be focused', () => {
    renderPhoneNavigation({ isOpen: false })
    const drawer = document.querySelector('.phone-slide-menu')!
    expect(drawer).toHaveAttribute('inert')
  })

  it('names each New button with the singular kind (New person, not New people)', () => {
    renderPhoneNavigation({ items: mobileNavigationItems() })
    expect(screen.getByRole('button', { name: 'New person' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New people' })).not.toBeInTheDocument()
  })
})

function renderPhoneNavigationProps(overrides: Partial<PhoneNavigationProps> = {}): PhoneNavigationProps {
  return {
    isOpen: true,
    items: defaultPhoneNavigationItems,
    activeSection: undefined,
    onSelectItem: vi.fn(),
    onRunAction: vi.fn(),
    onClose: vi.fn(),
    currentVaultName: 'Vault',
    gitBranch: 'poutine_1',
    activeModelUsageLabel: 'ollama · qwen',
    advancedMode: false,
    visibleUtilityNavRows: defaultVisibleUtilityNavRows,
    settingsSidebarItem: { label: 'Settings', icon: null },
    toggleAppMode: vi.fn(),
    navActions: vaultActionSpies().navActions,
    openUtilityPanel: vi.fn(),
    openEvalPanel: vi.fn(),
    openCloseTabsMenu: vi.fn(),
    openTabOverview: vi.fn(),
    tabOverviewDisabled: false,
    ...overrides,
  }
}

describe('PhoneNavigationShell before the workspace is ready', () => {
  // A "New …" tap before the vault is ready did nothing (the create orchestrators return while
  // !workspaceReady), so the iPhone menu's New task looked dead and the mobile-layout e2e timed
  // out waiting for the panel. Like the iPad sidebar, the button is disabled until ready.
  it('disables a list\'s New button until the workspace is ready', () => {
    const items: PhoneNavigationProps['items'] = [{
      id: 'tasks', kind: 'objectList', label: 'Tasks', iconName: 'list-todo', activeKey: 'tasks',
      action: { type: 'open-list', section: 'tasks' }, newAction: { type: 'new-object', kind: 'task', mode: 'same-group' }, newLabel: 'New task',
    } as PhoneNavigationProps['items'][number]]
    const onRunAction = vi.fn()
    vaultSettingsState.workspaceReady = false
    try {
      const { rerender } = renderPhoneNavigation({ items, onRunAction })
      expect(screen.getByRole('button', { name: 'New task' })).toBeDisabled()
      vaultSettingsState.workspaceReady = true
      rerender(<PhoneNavigationShell {...renderPhoneNavigationProps({ items, onRunAction })} />)
      expect(screen.getByRole('button', { name: 'New task' })).toBeEnabled()
    } finally {
      vaultSettingsState.workspaceReady = true
    }
  })
})
