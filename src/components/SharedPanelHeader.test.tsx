import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { panelHeaderReserveProperty, SharedPanelHeader } from './SharedPanelHeader'

function slots() {
  return {
    title: 'Task · Name',
    findBar: <input aria-label="Find" />,
    linkCount: <button type="button">2 links</button>,
    actions: <button type="button">More actions</button>,
  }
}

describe('SharedPanelHeader', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as { Capacitor?: unknown }).Capacitor
  })

  it('puts the find bar, link count, and actions in one desktop row', () => {
    const { container } = render(<SharedPanelHeader {...slots()} />)
    const header = container.querySelector('.shared-panel-header')
    expect(header).toBeInTheDocument()
    expect(header?.querySelector('.shared-panel-header-leading')).toContainElement(screen.getByRole('textbox', { name: 'Find' }))
    const trailing = header?.querySelector('.shared-panel-header-trailing')
    const linkCount = screen.getByRole('button', { name: '2 links' })
    const actions = screen.getByRole('button', { name: 'More actions' })
    expect(trailing).toContainElement(linkCount)
    expect(trailing).toContainElement(actions)
    expect(linkCount.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(container.querySelector('.native-panel-overflow-anchor')).toBeNull()
    expect(screen.queryByText('Task · Name')).not.toBeInTheDocument()
  })

  it('keeps a desktop row when the only control is More actions', () => {
    const { container } = render(<SharedPanelHeader actions={<button type="button">More actions</button>} />)
    expect(container.querySelector('.shared-panel-header')).toContainElement(screen.getByRole('button', { name: 'More actions' }))
    expect(container.querySelector('.panel-overflow-anchor')).toBeNull()
  })

  it('moves the link count and More actions to the corner while the find bar is closed (R26d)', () => {
    const { container, rerender } = render(<SharedPanelHeader linkCount={slots().linkCount} actions={slots().actions} />)
    const header = container.querySelector('.shared-panel-header')
    expect(header).toHaveClass('shared-panel-header-corner')
    expect(header?.querySelector('.shared-panel-header-leading')).toBeNull()
    expect(header?.querySelector('.shared-panel-header-trailing')).toContainElement(screen.getByRole('button', { name: 'More actions' }))
    rerender(<SharedPanelHeader {...slots()} />)
    expect(container.querySelector('.shared-panel-header')).not.toHaveClass('shared-panel-header-corner')
  })

  it('publishes the corner buttons\' width on the card and removes it on unmount', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 27.4 } as DOMRect)
    const card = document.body.appendChild(document.createElement('section'))
    const { unmount } = render(<SharedPanelHeader actions={slots().actions} />, { container: card })
    expect(card.style.getPropertyValue(panelHeaderReserveProperty)).toBe('28px')
    unmount()
    expect(card.style.getPropertyValue(panelHeaderReserveProperty)).toBe('')
    card.remove()
  })

  it('renders nothing on desktop when the row would be empty', () => {
    const { container } = render(<SharedPanelHeader title="Unused on desktop" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('uses the web iPhone title row for the same slots', () => {
    const { container } = render(
      <DeviceClassContext.Provider value="iphone">
        <SharedPanelHeader {...slots()} />
      </DeviceClassContext.Provider>,
    )
    const row = container.querySelector('.phone-title-row')
    expect(row).toHaveTextContent('Task · Name')
    expect(row).toContainElement(screen.getByRole('textbox', { name: 'Find' }))
    const trailing = row?.querySelector('.shared-panel-header-trailing')
    const linkCount = screen.getByRole('button', { name: '2 links' })
    const actions = screen.getByRole('button', { name: 'More actions' })
    expect(trailing).toContainElement(linkCount)
    expect(trailing).toContainElement(actions)
    expect(linkCount.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.querySelector('.shared-panel-header')).toBeNull()
    expect(container.querySelector('.panel-overflow-anchor')).toBeNull()
  })

  it('mounts native iPhone actions in the zero-height anchor and hides the title', () => {
    ;(globalThis as { Capacitor?: { isNativePlatform: () => boolean } }).Capacitor = { isNativePlatform: () => true }
    const { container } = render(
      <DeviceClassContext.Provider value="iphone">
        <SharedPanelHeader {...slots()} />
      </DeviceClassContext.Provider>,
    )
    const anchor = container.querySelector('.native-panel-overflow-anchor')
    expect(anchor).toContainElement(screen.getByRole('button', { name: '2 links' }))
    expect(anchor).toContainElement(screen.getByRole('button', { name: 'More actions' }))
    expect(container.querySelector('.phone-title-row')).toBeNull()
    expect(container.querySelector('.shared-panel-header')).toBeNull()
    expect(screen.queryByText('Task · Name')).not.toBeInTheDocument()
  })
})
