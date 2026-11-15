import { fireEvent, render, screen } from '@testing-library/react'
import { FileText } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import { PanelTabTrigger, PanelTabs } from './PanelTabs'

describe('PanelTabTrigger', () => {
  it('renders a workspace tab trigger with existing tab semantics', () => {
    const onClick = vi.fn()
    const onKeyDown = vi.fn()
    render(
      <PanelTabTrigger id="workspace-tab-a" controls="workspace-tabpanel-left-0"
        active
        icon={<FileText size={14} />}
        title="Notes"
        tooltip="Notes"
        onClick={onClick}
        onKeyDown={onKeyDown}
      />,
    )

    const tab = screen.getByRole('tab', { name: 'Notes' })
    expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(tab.querySelector('.workspace-tab-icon')).toContainElement(tab.querySelector('svg'))
    expect(tab.querySelector('.workspace-tab-label')).toHaveTextContent('Notes')

    fireEvent.click(tab)
    fireEvent.keyDown(tab, { key: 'ArrowRight', altKey: true })
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onKeyDown).toHaveBeenCalledTimes(1)
  })

  it('only shows tooltip data when the label is ellipsized', () => {
    render(
      <PanelTabTrigger id="workspace-tab-a" controls="workspace-tabpanel-left-0"
        active={false}
        icon={<FileText size={14} />}
        title="Very long title"
        tooltip="Full title"
        onClick={() => undefined}
        onKeyDown={() => undefined}
      />,
    )
    const tab = screen.getByRole('tab', { name: 'Very long title' })
    const label = screen.getByText('Very long title')
    Object.defineProperty(label, 'scrollWidth', { configurable: true, value: 120 })
    Object.defineProperty(label, 'clientWidth', { configurable: true, value: 40 })

    fireEvent.pointerEnter(tab)
    expect(tab).toHaveAttribute('data-tooltip', 'Full title')

    fireEvent.pointerLeave(tab)
    expect(tab).not.toHaveAttribute('data-tooltip')
  })
})

describe('PanelTabs', () => {
  it('provides the shared workspace tabs landmark', () => {
    render(<PanelTabs className="workspace-tabs"><div>Body</div></PanelTabs>)

    expect(screen.getByRole('region', { name: 'Workspace tabs' })).toHaveClass('workspace-tabs')
  })
})
