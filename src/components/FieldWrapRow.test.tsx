import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FieldWrapRow } from './FieldWrapRow'

describe('FieldWrapRow', () => {
  it('preserves form grid compatibility while adding wrap-row ownership', () => {
    render(
      <FieldWrapRow className="custom-row">
        <span>Field</span>
      </FieldWrapRow>,
    )

    const row = screen.getByText('Field').parentElement
    expect(row).toHaveClass('form-field-grid')
    expect(row).toHaveClass('natural-width-grid')
    expect(row).toHaveClass('field-wrap-row')
    expect(row).toHaveClass('custom-row')
  })
})
