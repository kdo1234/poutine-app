import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TextLinkLayer } from './TextLinkLayer'

function Field({ value }: { value: string }) {
  return (
    <span className="field-control">
      <input aria-label="Name" value={value} readOnly />
      <TextLinkLayer value={value} />
    </span>
  )
}

describe('TextLinkLayer', () => {
  it('draws nothing for text without a web address', () => {
    const { container } = render(<Field value="Call Anna about the budget" />)
    expect([...container.querySelector('.field-control')?.children ?? []].map((child) => child.tagName)).toEqual(['INPUT'])
  })

  it('draws the whole text with the address as a link, and goes transparent while its field has focus', () => {
    const { container } = render(<Field value="Spec: www.example.com/spec." />)
    const layer = container.querySelector('.text-link-layer')
    expect(layer).toHaveTextContent('Spec: www.example.com/spec.')
    expect(screen.getByRole('link', { name: 'www.example.com/spec' })).toHaveAttribute('href', 'https://www.example.com/spec')

    const input = screen.getByRole('textbox', { name: 'Name' })
    act(() => input.focus())
    expect(layer).toHaveClass('is-editing')
    act(() => input.blur())
    expect(layer).not.toHaveClass('is-editing')
  })
})
