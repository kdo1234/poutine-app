import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TabOverviewGrid } from './PhoneTabOverview'
import { orderedOverviewPanels, overviewOrderPanelIds } from './phoneTabOverviewModel'
import type { WorkspacePanel } from '../app/types'

const panels: WorkspacePanel[] = [
  { id: 'alpha', vaultId: 'vault_test', type: 'list', section: 'tasks' },
  { id: 'bravo', vaultId: 'vault_test', type: 'chat', chatId: 'chat_260604_120000_0a0a' },
  { id: 'charlie', vaultId: 'vault_test', type: 'note', noteId: 'note-1' },
]

function titleFor(panel: WorkspacePanel) {
  return panel.id.toUpperCase()
}

function renderOverviewGrid(overrides: Partial<Parameters<typeof TabOverviewGrid>[0]> = {}) {
  const props: Parameters<typeof TabOverviewGrid>[0] = {
    panels,
    activePanelId: 'alpha',
    orderPanelIds: ['charlie', 'bravo', 'alpha'],
    panelTitle: titleFor,
    panelIcon: () => <span data-testid="panel-icon" />,
    onSelectPanel: vi.fn(),
    onClosePanel: vi.fn(),
    ...overrides,
  }
  return {
    ...render(<TabOverviewGrid {...props} />),
    props,
  }
}

describe('PhoneTabOverview', () => {
  it('orders tabs by the supplied visible order', () => {
    expect(orderedOverviewPanels(panels, ['bravo', 'alpha']).map((panel) => panel.id)).toEqual(['bravo', 'alpha', 'charlie'])
  })

  it('keeps panel order when the order list is empty on initial render', () => {
    const orderIds = overviewOrderPanelIds(panels, [], 'bravo')

    expect(orderedOverviewPanels(panels, orderIds).map((panel) => panel.id)).toEqual(['alpha', 'bravo', 'charlie'])
  })

  it('does not move a newly active tab when order is incomplete', () => {
    const orderIds = overviewOrderPanelIds(panels, ['bravo', 'alpha'], 'charlie')

    expect(orderedOverviewPanels(panels, orderIds).map((panel) => panel.id)).toEqual(['bravo', 'alpha', 'charlie'])
  })

  it('does not include the Tabs panel in the overview list', () => {
    render(
      <TabOverviewGrid
        panels={[...panels, { id: 'utility:tabs', vaultId: 'vault_test', type: 'utility', utility: 'tabs' }]}
        activePanelId="utility:tabs"
        orderPanelIds={['alpha', 'bravo', 'charlie', 'utility:tabs']}
        panelTitle={titleFor}
        panelIcon={() => <span data-testid="panel-icon" />}
        onSelectPanel={vi.fn()}
        onClosePanel={vi.fn()}
      />,
    )

    expect(screen.queryByRole('button', { name: 'UTILITY:TABS' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'CHARLIE' })).toBeInTheDocument()
  })

  it('scrolls to the bottom when rendered as the Tabs panel', () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function scrollHeightForElement(this: HTMLElement) {
      if (this.classList.contains('phone-tab-overview-grid')) return 480
      if (this.classList.contains('screen-scroll')) return 960
      return 0
    })

    render(
      <div className="screen-scroll" data-testid="scroll-parent">
        <TabOverviewGrid
          panels={panels}
          activePanelId="charlie"
          orderPanelIds={['alpha', 'bravo', 'charlie']}
          panelTitle={titleFor}
          panelIcon={() => <span data-testid="panel-icon" />}
          onSelectPanel={vi.fn()}
          onClosePanel={vi.fn()}
          autoScrollToBottom
        />
      </div>,
    )
    const grid = screen.getByRole('list')
    const scrollParent = screen.getByTestId('scroll-parent')

    expect(grid.scrollTop).toBe(0)
    expect(scrollParent.scrollTop).toBe(960)
    scrollHeight.mockRestore()
  })

  it('selects and closes tabs from separate controls', () => {
    const onSelectPanel = vi.fn()
    const onClosePanel = vi.fn()
    render(
      <TabOverviewGrid
        panels={panels}
        activePanelId="alpha"
        orderPanelIds={['charlie', 'bravo', 'alpha']}
        panelTitle={titleFor}
        panelIcon={() => <span data-testid="panel-icon" />}
        onSelectPanel={onSelectPanel}
        onClosePanel={onClosePanel}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'BRAVO' }))
    expect(onSelectPanel).toHaveBeenCalledWith('bravo')

    const charlieCard = screen.getByText('CHARLIE').closest('.phone-tab-overview-card')
    expect(charlieCard).not.toBeNull()
    fireEvent.click(within(charlieCard as HTMLElement).getByRole('button', { name: 'Close CHARLIE' }))
    expect(onClosePanel).toHaveBeenCalledWith('charlie')
    expect(onSelectPanel).toHaveBeenCalledTimes(1)
  })

  it('shows object type labels without selected card styling', () => {
    render(
      <TabOverviewGrid
        panels={panels}
        activePanelId="charlie"
        orderPanelIds={['charlie']}
        panelTitle={titleFor}
        panelIcon={() => <span data-testid="panel-icon" />}
        onSelectPanel={vi.fn()}
        onClosePanel={vi.fn()}
      />,
    )

    const charlieCard = screen.getByText('CHARLIE').closest('.phone-tab-overview-card')
    expect(charlieCard).not.toBeNull()
    expect(within(charlieCard as HTMLElement).getByText('Note')).toHaveClass('phone-tab-overview-card-type')
    expect(charlieCard).not.toHaveClass('is-active')
    expect(within(charlieCard as HTMLElement).getByRole('button', { name: 'CHARLIE' })).not.toHaveClass('button-selected')
    const bravoCard = screen.getByText('BRAVO').closest('.phone-tab-overview-card')
    expect(bravoCard).not.toBeNull()
    expect(within(bravoCard as HTMLElement).queryByText('Chat')).not.toBeInTheDocument()
  })

  it('tracks a card swipe and closes the tab when released past the threshold', () => {
    vi.useFakeTimers()
    const onClosePanel = vi.fn()
    renderOverviewGrid({ onClosePanel })

    const bravoCard = screen.getByText('BRAVO').closest('.phone-tab-overview-card')
    expect(bravoCard).not.toBeNull()
    fireEvent.pointerDown(bravoCard as HTMLElement, { pointerType: 'touch', clientX: 260, clientY: 240 })
    fireEvent.pointerMove(bravoCard as HTMLElement, { pointerType: 'touch', clientX: 188, clientY: 250 })
    expect(bravoCard).toHaveAttribute('data-swipe-active', 'true')
    expect(bravoCard).toHaveStyle({ '--phone-tab-card-swipe-offset': '-72px' })
    expect(onClosePanel).not.toHaveBeenCalled()

    fireEvent.pointerUp(bravoCard as HTMLElement, { pointerType: 'touch', clientX: 188, clientY: 250 })
    vi.advanceTimersByTime(120)
    expect(onClosePanel).toHaveBeenCalledWith('bravo')
    vi.useRealTimers()
  })

  it('keeps small horizontal movement from closing a card', () => {
    const onClosePanel = vi.fn()
    renderOverviewGrid({ onClosePanel })

    const bravoCard = screen.getByText('BRAVO').closest('.phone-tab-overview-card')
    fireEvent.pointerDown(bravoCard as HTMLElement, { pointerType: 'touch', clientX: 260, clientY: 240 })
    fireEvent.pointerMove(bravoCard as HTMLElement, { pointerType: 'touch', clientX: 230, clientY: 248 })

    expect(onClosePanel).not.toHaveBeenCalled()
  })
})
