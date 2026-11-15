import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { TextButton } from './TextButton'

describe('TextButton', () => {
  it('renders a shared command button with variant styling', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<TextButton variant="subtle" onClick={onClick}>Restore</TextButton>)

    const button = screen.getByRole('button', { name: 'Restore' })
    expect(button).toHaveClass('text-button')
    expect(button).toHaveClass('text-button-subtle')

    await user.click(button)
    expect(onClick).toHaveBeenCalled()
  })

  it('renders an icon and text through stable slots', () => {
    render(<TextButton icon={<span data-testid="button-icon">D</span>}>Download</TextButton>)

    const button = screen.getByRole('button', { name: 'Download' })
    expect(button.querySelector('.text-button-icon')).toContainElement(screen.getByTestId('button-icon'))
    expect(button.querySelector('.text-button-label')).toHaveTextContent('Download')
  })

  it('renders a trailing icon after the label in the shared icon slot', () => {
    render(<TextButton icon={<span data-testid="lead">L</span>} trailingIcon={<span data-testid="trail">T</span>}>Vault</TextButton>)

    const button = screen.getByRole('button', { name: 'Vault' })
    const parts = Array.from(button.children)
    expect(parts.map((part) => part.className)).toEqual(['text-button-icon', 'text-button-label', 'text-button-icon text-button-icon-end'])
    expect(parts[2]).toContainElement(screen.getByTestId('trail'))
    expect(parts[2]).toHaveAttribute('aria-hidden', 'true')
  })

  it('adds a label class and forwards a ref to the button', () => {
    let element: HTMLButtonElement | null = null
    render(<TextButton ref={(node) => { element = node }} labelClassName="menu-label">Tabs</TextButton>)

    const button = screen.getByRole('button', { name: 'Tabs' })
    expect(element).toBe(button)
    expect(button.querySelector('.text-button-label')).toHaveClass('menu-label')
  })

  it('renders an icon-only text button without an empty label slot', () => {
    render(<TextButton aria-label="Save raw file" icon={<span>S</span>} />)

    const button = screen.getByRole('button', { name: 'Save raw file' })
    expect(button.querySelector('.text-button-label')).toBeNull()
    expect(button.querySelector('.text-button-icon')).not.toBeNull()
  })

  it('renders unwrapped children for multi-part rows', () => {
    render(
      <TextButton unwrappedChildren className="history-row">
        <span className="row-title">Title</span>
        <small className="row-meta">meta</small>
      </TextButton>,
    )

    const button = screen.getByRole('button', { name: /Title/ })
    expect(button.querySelector('.text-button-label')).toBeNull()
    expect(Array.from(button.children).map((part) => part.className)).toEqual(['row-title', 'row-meta'])
  })

  it('maps the danger variant to the shared danger role', () => {
    render(<TextButton variant="danger">Delete</TextButton>)
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass('button-base', 'button-text', 'text-button', 'button-danger')
  })
})
