import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FieldDictationButton } from './FieldDictationButton'

describe('FieldDictationButton', () => {
  it('renders the shared field dictation button class and forwards button props', () => {
    const onClick = vi.fn()
    render(
      <FieldDictationButton aria-label="Transcribe search" onClick={onClick}>
        Mic
      </FieldDictationButton>,
    )

    const button = screen.getByRole('button', { name: 'Transcribe search' })
    expect(button).toHaveAttribute('type', 'button')
    expect(button).toHaveClass('field-dictation-button')

    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('wraps the icon in the shared centering element', () => {
    render(
      <FieldDictationButton aria-label="Transcribe search">
        <svg aria-hidden="true" />
      </FieldDictationButton>,
    )

    const button = screen.getByRole('button', { name: 'Transcribe search' })
    const icon = button.querySelector('.field-dictation-button-icon')
    expect(icon).toBeInTheDocument()
    expect(icon?.querySelector('svg')).toBeInTheDocument()
  })
})
