import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, appSettingsForTestVault, installWorkspaceApi, windowSessionGroupsForTestLayout } from '../test/appTestUtils'
import App from '../App'

vi.mock('../app/deviceClass', () => ({
  getDeviceClass: () => 'ipad',
  setDeviceClass: vi.fn(),
  knownDeviceClass: () => Promise.resolve('ipad'),
  isMobileBuild: () => true,
  isMacDeviceClass: (deviceClass: string) => deviceClass === 'mac',
  isPhoneDeviceClass: (deviceClass: string) => deviceClass === 'iphone',
  isIPadDeviceClass: (deviceClass: string) => deviceClass === 'ipad',
  isWindowsDeviceClass: (deviceClass: string) => deviceClass === 'windows',
  isDesktopDeviceClass: (deviceClass: string) => deviceClass === 'mac' || deviceClass === 'windows',
  isMobileDeviceClass: (deviceClass: string) => deviceClass !== 'mac' && deviceClass !== 'windows',
}))

async function openTasksPanel(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
  await user.click(screen.getByRole('button', { name: /^tasks$/i }))
}

async function expandTasksPanel(user: ReturnType<typeof userEvent.setup>) {
  await openTasksPanel(user)
  const workspaceTabs = screen.getByLabelText('Workspace tabs')
  const tasksPanel = screen.getByRole('region', { name: /^tasks$/i })
  await user.click(within(tasksPanel).getByRole('button', { name: /^more actions$/i }))
  fireEvent.click(screen.getByRole('menuitem', { name: /^expand panel$/i }))
  await waitFor(() => expect(workspaceTabs).toHaveClass('is-panel-expanded'))
  return { workspaceTabs, tasksPanel }
}

async function renderTasksProjectsLayout() {
  const api = installWorkspaceApi()
  api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
    windowSession: { groups: windowSessionGroupsForTestLayout({
      activeWorkspaceTabId: 'list:chats',
      activeRightWorkspaceTabIds: ['list:tasks'],
      rightWorkspaceTabGroups: [['list:tasks', 'list:projects']],
      workspacePanels: [
        { id: 'list:chats', vaultId: 'vault_test', type: 'list', section: 'chats' },
        { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
        { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
      ],
    }) },
  }))
  render(<App />)

  await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
  return screen.findByRole('region', { name: /right workspace tab group/i })
}

describe('Poutine iPad workspace tabs', () => {
  setupAppTestLifecycle()

  it('opens the workspace tab context menu from a stationary tab long press', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    render(<App />)

    await openTasksPanel(user)
    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    const tasksTab = within(rightGroup).getByRole('tab', { name: /^tasks$/i }).closest('.workspace-tab') as HTMLElement

    vi.useFakeTimers()
    try {
      fireEvent.touchStart(tasksTab, { touches: [{ identifier: 1, clientX: 240, clientY: 20 }] })
      fireEvent.pointerDown(tasksTab, { button: 0, isPrimary: true, pointerType: 'touch', clientX: 240, clientY: 20 })
      act(() => { vi.advanceTimersByTime(700) })
      expect(screen.getByRole('menuitem', { name: /^close tab$/i })).toBeInTheDocument()

      fireEvent.touchEnd(window, { changedTouches: [{ identifier: 1, clientX: 240, clientY: 20 }] })
      expect(screen.getByRole('menuitem', { name: /^close tab$/i })).toBeInTheDocument()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('restores an expanded tab from a two-finger swipe down near the top edge', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    render(<App />)

    const { workspaceTabs } = await expandTasksPanel(user)

    fireEvent.touchStart(workspaceTabs, {
      touches: [
        { identifier: 1, clientX: 220, clientY: 18 },
        { identifier: 2, clientX: 360, clientY: 20 },
      ],
    })
    fireEvent.touchMove(workspaceTabs, {
      touches: [
        { identifier: 1, clientX: 224, clientY: 112 },
        { identifier: 2, clientX: 364, clientY: 114 },
      ],
    })

    await waitFor(() => expect(workspaceTabs).not.toHaveClass('is-panel-expanded'))
  })

  it('marks iPad tab panel changes with direction-aware motion', async () => {
    const user = userEvent.setup()
    const rightGroup = await renderTasksProjectsLayout()
    await user.click(within(rightGroup).getByRole('tab', { name: /^projects$/i }))
    await waitFor(() => {
      const panel = rightGroup.querySelector('.workspace-tab-panel')
      expect(panel).toHaveClass('motion-tablet-panel')
      expect(panel).toHaveAttribute('data-tablet-panel-motion', 'forward')
    })

    await user.click(within(rightGroup).getByRole('tab', { name: /^tasks$/i }))
    await waitFor(() => expect(rightGroup.querySelector('.workspace-tab-panel')).toHaveAttribute('data-tablet-panel-motion', 'back'))
  })

  it('tracks iPad panel swipe before switching tabs', async () => {
    const rightGroup = await renderTasksProjectsLayout()
    const panel = rightGroup.querySelector('.workspace-tab-panel') as HTMLElement

    fireEvent.touchStart(panel, { touches: [{ identifier: 1, clientX: 300, clientY: 240 }] })
    fireEvent.touchMove(panel, { touches: [{ identifier: 1, clientX: 260, clientY: 244 }] })

    expect(panel).toHaveAttribute('data-panel-swipe-active', 'true')
    expect(panel).toHaveAttribute('data-panel-swipe-direction', 'forward')
    // The preview shows the projects list (the vault's Inbox project, read through the device index).
    await waitFor(() => expect(panel.querySelector('.panel-swipe-preview')).toHaveTextContent('Inbox'))
    expect(panel).toHaveStyle({ '--panel-swipe-offset': '-40px' })
    expect(within(rightGroup).getByRole('tab', { name: /^tasks$/i })).toHaveAttribute('aria-selected', 'true')

    fireEvent.touchEnd(window, { changedTouches: [{ identifier: 1, clientX: 220, clientY: 244 }] })
    await waitFor(() => expect(within(rightGroup).getByRole('tab', { name: /^projects$/i })).toHaveAttribute('aria-selected', 'true'))
  })
})
