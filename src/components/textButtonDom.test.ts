import { render } from '@testing-library/react'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { TextButton } from './TextButton'
import { createTextButtonElement, textButtonClassName } from './textButtonDom'

describe('createTextButtonElement', () => {
  it('emits the same classes and slots as TextButton', () => {
    const icon = document.createElement('svg')
    const { button } = createTextButtonElement({ label: 'Learn', icon, className: 'extra', variant: 'subtle' })
    const { container } = render(createElement(TextButton, { icon: createElement('svg'), className: 'extra', variant: 'subtle' }, 'Learn'))
    const reactButton = container.querySelector('button')!

    expect(button.className).toBe(reactButton.className)
    expect(button.type).toBe('button')
    expect(Array.from(button.children).map((part) => part.className)).toEqual(['text-button-icon', 'text-button-label'])
    expect(Array.from(reactButton.children).map((part) => part.className)).toEqual(['text-button-icon', 'text-button-label'])
    expect(button.querySelector('.text-button-icon')).toHaveAttribute('aria-hidden', 'true')
    expect(button.querySelector('.text-button-label')).toHaveTextContent('Learn')
  })

  it('wires aria-label, disabled and click', () => {
    const onClick = vi.fn()
    const { button } = createTextButtonElement({ label: 'Go', ariaLabel: 'Go now', onClick })
    button.click()
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(button).toHaveAttribute('aria-label', 'Go now')
    expect(createTextButtonElement({ label: 'Off', disabled: true }).button.disabled).toBe(true)
  })

  it('maps variants to the shared role classes', () => {
    expect(textButtonClassName('danger').split(' ')).toContain('button-danger')
    expect(textButtonClassName('subtle').split(' ')).toEqual(expect.arrayContaining(['button-subtle', 'text-button-subtle']))
  })
})
