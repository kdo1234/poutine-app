import { render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { QuickAddPopupLayer, type QuickAddInput } from './QuickAddPopupLayer'

describe('QuickAddPopupLayer', () => {
  it('draws the rows in the phone tray, a labelled dialog, when asked for a tray', () => {
    const anchorRef = createRef<QuickAddInput>()
    render(<QuickAddPopupLayer tray label="Pick a person" anchorRef={anchorRef} onDismiss={vi.fn()}><button type="button">Riley</button></QuickAddPopupLayer>)
    expect(screen.getByRole('dialog', { name: 'Pick a person' }).className).toContain('quick-add-tray')
    expect(screen.getByRole('button', { name: 'Riley' })).toBeTruthy()
  })
})
