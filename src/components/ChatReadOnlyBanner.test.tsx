import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ChatReadOnlyBanner } from './ChatReadOnlyBanner'

describe('ChatReadOnlyBanner', () => {
  it('names the device and Continue fires', async () => {
    const onContinue = vi.fn()
    render(<ChatReadOnlyBanner deviceName="Old iPhone" busy={false} onContinue={onContinue} />)
    expect(screen.getByText('Started on Old iPhone. Any reply appears here after Old iPhone syncs.')).toBeTruthy()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue on this device' }))
    expect(onContinue).toHaveBeenCalledOnce()
  })

  it('is off while busy', () => {
    render(<ChatReadOnlyBanner deviceName="Old iPhone" busy onContinue={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Continue on this device' }).hasAttribute('disabled')).toBe(true)
  })
})
