import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { OrderCardInput } from './OrderCardInput'

const items = ['tokenize', 'embed', 'attend']

describe('OrderCardInput (order cards, M2)', () => {
  it('places items by tapping, and reports an exact order as correct', async () => {
    const user = userEvent.setup()
    const onCheck = vi.fn()
    render(<OrderCardInput items={items} seed="card_1" checked={false} onCheck={onCheck} />)
    expect(screen.getByRole('button', { name: 'Check' })).toBeDisabled()
    for (const item of items) await user.click(screen.getByRole('button', { name: `Place “${item}”` }))
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(onCheck).toHaveBeenCalledWith(true, ['tokenize', 'embed', 'attend'])
  })

  it('reports a wrong order, and lets a placed item go back to the pool', async () => {
    const user = userEvent.setup()
    const onCheck = vi.fn()
    render(<OrderCardInput items={items} seed="card_1" checked={false} onCheck={onCheck} />)
    await user.click(screen.getByRole('button', { name: 'Place “embed”' }))
    await user.click(screen.getByRole('button', { name: 'Remove “embed”' }))
    expect(screen.getByRole('button', { name: 'Place “embed”' })).toBeInTheDocument()
    for (const item of ['attend', 'embed', 'tokenize']) await user.click(screen.getByRole('button', { name: `Place “${item}”` }))
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(onCheck).toHaveBeenCalledWith(false, ['attend', 'embed', 'tokenize'])
  })

  it('once checked, shows the correct order and freezes the input', () => {
    render(<OrderCardInput items={items} seed="card_1" checked onCheck={vi.fn()} />)
    expect(screen.getByText('Not quite. The order is:')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Check' })).not.toBeInTheDocument()
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled()
  })
})
