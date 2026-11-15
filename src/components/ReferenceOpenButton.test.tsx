import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ReferenceOpenButton } from './ReferenceOpenButton'

describe('ReferenceOpenButton', () => {
  it('opens the object it names and keeps the click from reaching the field around it', () => {
    const onOpen = vi.fn()
    const onParentClick = vi.fn()
    render(<div onClick={onParentClick}><ReferenceOpenButton label="Open Alpha" target={{ kind: 'project', id: 'project_alpha', title: 'Alpha' }} onOpen={onOpen} /></div>)
    fireEvent.click(screen.getByRole('button', { name: 'Open Alpha' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onParentClick).not.toHaveBeenCalled()
  })
})
