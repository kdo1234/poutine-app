import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { CurrentUserSettings } from './CurrentUserSettings'

describe('CurrentUserSettings', () => {
  it('shows the Current User heading and the person chooser', () => {
    render(<CurrentUserSettings currentUserField={<input aria-label="Current user" readOnly value="" />} />)
    expect(screen.getByRole('heading', { name: 'Current User', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Current user' })).toBeInTheDocument()
  })
})
