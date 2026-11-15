import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { QuickCheckSheet } from './QuickCheckSheet'
import { testPack } from './__fixtures__/testPack.ts'
import { at } from '../../test/at';

const softmax = testPack.concepts.find((item) => item.id === 'softmax')!

describe('QuickCheckSheet', () => {
  it('picks two eligible cards, understanding first (shape, formula); code is excluded', () => {
    render(<QuickCheckSheet concept={softmax} onFinish={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByText(/What is the shape of/)).toBeInTheDocument()
    expect(screen.queryByText(/Who introduced/)).not.toBeInTheDocument()
    // The formula card's `▢` blank renders through KaTeX (see domain/clozeBlanks.ts), so the
    // literal character is gone from the DOM and the surrounding text is what remains.
    expect(screen.getByText(/softmax\(z\)_i =/)).toBeInTheDocument()
    expect(document.querySelectorAll('.katex').length).toBeGreaterThan(0)
    expect(screen.queryByText(/numerically stable/)).not.toBeInTheDocument()
  })

  it('disables "Mark concept done" until every card is answered, then reports the grades', async () => {
    const user = userEvent.setup()
    const onNextConcept = vi.fn()
    const twoFacts = {
      ...softmax,
      cards: [
        { id: 'c0', type: 'fact' as const, front: 'Who introduced softmax?', back: 'Bridle.' },
        { id: 'c1', type: 'fact' as const, front: 'When?', back: '1990.' },
      ],
    }
    render(<QuickCheckSheet concept={twoFacts} onFinish={onNextConcept} onCancel={vi.fn()} />)

    const nextButton = screen.getByRole('button', { name: 'Mark concept done' })
    expect(nextButton).toBeDisabled()

    await user.click(at(screen.getAllByRole('button', { name: 'Show answer' }), 0))
    await user.click(at(screen.getAllByRole('button', { name: 'Good' }), 0))
    expect(nextButton).toBeDisabled()

    await user.click(at(screen.getAllByRole('button', { name: 'Show answer' }), 0))
    await user.click(at(screen.getAllByRole('button', { name: 'Easy' }), 1))

    expect(nextButton).toBeEnabled()
    await user.click(nextButton)
    expect(onNextConcept).toHaveBeenCalledWith([
      { learnRef: 'softmax#card:c0', grade: 'good' },
      { learnRef: 'softmax#card:c1', grade: 'easy' },
    ])
  })

  it('calls onCancel from "Not now"', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    render(<QuickCheckSheet concept={softmax} onFinish={vi.fn()} onCancel={onCancel} />)
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(onCancel).toHaveBeenCalled()
  })

  it('shape cards auto-grade from a typed, whitespace-normalized answer', async () => {
    const user = userEvent.setup()
    const shapeOnly = { ...softmax, cards: [at(softmax.cards, 2)] }
    const onNextConcept = vi.fn()
    render(<QuickCheckSheet concept={shapeOnly} onFinish={onNextConcept} onCancel={vi.fn()} />)

    await user.type(screen.getByLabelText('Your answer'), '  (B,   T, V) ')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(screen.getByText('Correct.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Mark concept done' }))
    expect(onNextConcept).toHaveBeenCalledWith([{ learnRef: 'softmax#card:c2', grade: 'good' }])
  })

  it('grades a wrong shape answer "again"', async () => {
    const user = userEvent.setup()
    const shapeOnly = { ...softmax, cards: [at(softmax.cards, 2)] }
    render(<QuickCheckSheet concept={shapeOnly} onFinish={vi.fn()} onCancel={vi.fn()} />)
    await user.type(screen.getByLabelText('Your answer'), '(B, T)')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(screen.getByText(/Not quite/)).toBeInTheDocument()
  })

  it('puts an order card with items into order and auto-grades it', async () => {
    const user = userEvent.setup()
    const onFinish = vi.fn()
    const concept = {
      ...softmax,
      cards: [
        { id: 'c0', type: 'order' as const, front: 'In what order does softmax run?', back: 'max, exp, divide', items: ['subtract the max', 'exponentiate', 'divide by the sum'] },
        { id: 'c1', type: 'why' as const, front: 'Why subtract the max?', back: 'So exp never overflows.' },
      ],
    }
    render(<QuickCheckSheet concept={concept} onFinish={onFinish} onCancel={vi.fn()} />)
    for (const item of ['subtract the max', 'exponentiate', 'divide by the sum']) {
      await user.click(screen.getByRole('button', { name: `Place “${item}”` }))
    }
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(screen.getByText('Right order.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show answer' }))
    await user.click(screen.getByRole('button', { name: 'Hard' }))
    await user.click(screen.getByRole('button', { name: 'Mark concept done' }))
    // The why card is shown first (understanding before sequence), then the order card.
    expect(onFinish).toHaveBeenCalledWith([
      { learnRef: 'softmax#card:c1', grade: 'hard' },
      { learnRef: 'softmax#card:c0', grade: 'good' },
    ])
  })

  it('offers to save a wrong shape answer as a card (PLAN §16.1 item 4)', async () => {
    const user = userEvent.setup()
    const onSaveMistake = vi.fn().mockResolvedValue(true)
    const shapeOnly = { ...softmax, cards: [at(softmax.cards, 2)] }
    render(<QuickCheckSheet concept={shapeOnly} onFinish={vi.fn()} onCancel={vi.fn()} onSaveMistake={onSaveMistake} />)
    await user.type(screen.getByLabelText('Your answer'), '(B, T)')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    await user.click(screen.getByRole('button', { name: 'Save this mistake as a card' }))
    expect(onSaveMistake).toHaveBeenCalledWith({ front: expect.stringContaining('You answered: (B, T).'), back: '(B, T, V)' })
    expect(await screen.findByText('Saved as a card.')).toBeInTheDocument()
  })

  it('offers nothing to save after a right answer', async () => {
    const user = userEvent.setup()
    const shapeOnly = { ...softmax, cards: [at(softmax.cards, 2)] }
    render(<QuickCheckSheet concept={shapeOnly} onFinish={vi.fn()} onCancel={vi.fn()} onSaveMistake={vi.fn()} />)
    await user.type(screen.getByLabelText('Your answer'), '(B, T, V)')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(screen.queryByRole('button', { name: 'Save this mistake as a card' })).toBeNull()
  })
})
