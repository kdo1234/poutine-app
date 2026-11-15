import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { WarmUpStrip, type WarmUpCard } from './WarmUpStrip'

const textCard: WarmUpCard = { id: 'card_a', front: 'What is a tensor?', back: 'An n-d array.', cardType: 'name', template: null, conceptTitle: 'Tensor' }
const orderCard: WarmUpCard = {
  id: 'card_b',
  front: 'In what order?',
  back: 'a, b',
  cardType: 'order',
  template: { id: 'order-1', type: 'order', front: 'In what order?', back: 'a, b', items: ['a', 'b'] },
  conceptTitle: 'Matmul',
}

describe('WarmUpStrip (M3)', () => {
  it('renders nothing without cards', () => {
    const { container } = render(<WarmUpStrip cards={[]} onGrade={vi.fn()} onDismiss={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows where the cards come from and grades a card inline after revealing it', async () => {
    const user = userEvent.setup()
    const onGrade = vi.fn()
    render(<WarmUpStrip cards={[textCard, orderCard]} onGrade={onGrade} onDismiss={vi.fn()} />)
    expect(screen.getByRole('region', { name: 'Warm up' })).toBeInTheDocument()
    expect(screen.getByText('from Tensor, Matmul')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show answer' }))
    expect(screen.getByText('An n-d array.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Hard' }))
    expect(onGrade).toHaveBeenCalledWith('card_a', 'hard')
  })

  it('auto-grades an order card and highlights the suggested grade', async () => {
    const user = userEvent.setup()
    render(<WarmUpStrip cards={[orderCard]} onGrade={vi.fn()} onDismiss={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Place “a”' }))
    await user.click(screen.getByRole('button', { name: 'Place “b”' }))
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(screen.getByRole('button', { name: 'Good' })).toHaveClass('flashcard-grade-suggested')
  })

  it('is dismissible', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    render(<WarmUpStrip cards={[textCard]} onGrade={vi.fn()} onDismiss={onDismiss} />)
    await user.click(screen.getByRole('button', { name: 'Dismiss warm-up' }))
    expect(onDismiss).toHaveBeenCalled()
  })
})
