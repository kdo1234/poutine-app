import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PathView } from './PathView'
import { testPack } from './__fixtures__/testPack.ts'
import type { MasteryState } from '../domain/mastery.ts'

const statusFor = (id: string): MasteryState => (id === 'softmax' ? 'done' : id === 'matmul' ? 'in-progress' : 'not-started')

describe('PathView', () => {
  it('renders phases, steps, and concepts in path order', () => {
    render(
      <PathView pack={testPack} statusFor={statusFor} dueReviewCount={3} onContinue={vi.fn()} onOpenReview={vi.fn()} onSelectConcept={vi.fn()} />,
    )
    const titles = [...document.querySelectorAll('.learn-path-concept-title')].map((el) => el.textContent)
    // A prerequisite says which page needs it, instead of being indented.
    expect(titles).toEqual(['Softmax', 'Matrix multiplicationfor Scaled dot-product attention', 'Scaled dot-product attention'])
  })

  it('shows the due review count', () => {
    render(
      <PathView pack={testPack} statusFor={statusFor} dueReviewCount={3} onContinue={vi.fn()} onOpenReview={vi.fn()} onSelectConcept={vi.fn()} />,
    )
    expect(screen.getByText('Review · 3 due')).toBeInTheDocument()
  })

  it('shows a draft badge on draft concepts only', () => {
    render(
      <PathView pack={testPack} statusFor={statusFor} dueReviewCount={0} onContinue={vi.fn()} onOpenReview={vi.fn()} onSelectConcept={vi.fn()} />,
    )
    expect(screen.getByText('draft')).toBeInTheDocument()
  })

  it('labels phase 3+ as "later"', () => {
    const laterPack = {
      ...testPack,
      steps: [...testPack.steps, { phase: 3, n: 15, title: 'Chat format', uses: [] }],
    }
    render(
      <PathView pack={laterPack} statusFor={statusFor} dueReviewCount={0} onContinue={vi.fn()} onOpenReview={vi.fn()} onSelectConcept={vi.fn()} />,
    )
    expect(screen.getByText('later')).toBeInTheDocument()
  })

  it('calls onContinue and onSelectConcept', async () => {
    const user = userEvent.setup()
    const onContinue = vi.fn()
    const onSelectConcept = vi.fn()
    render(
      <PathView pack={testPack} statusFor={statusFor} dueReviewCount={0} onContinue={onContinue} onOpenReview={vi.fn()} onSelectConcept={onSelectConcept} />,
    )
    await user.click(screen.getByText('Continue'))
    expect(onContinue).toHaveBeenCalled()
    await user.click(screen.getByText('Softmax'))
    expect(onSelectConcept).toHaveBeenCalledWith('softmax')
  })

  it('colours a done concept by the recall of its cards (M7)', () => {
    render(
      <PathView
        pack={testPack}
        statusFor={statusFor}
        recallFor={(id) => (id === 'softmax' ? 0.42 : null)}
        dueReviewCount={0}
        onContinue={vi.fn()}
        onOpenReview={vi.fn()}
        onSelectConcept={vi.fn()}
      />,
    )
    const dot = screen.getByLabelText('Done · recall 42%')
    expect(dot).toHaveAttribute('data-recall', 'true')
    expect(dot.style.getPropertyValue('--learn-recall')).toBe('0.420')
    // An in-progress concept keeps its plain status colour.
    expect(screen.getByLabelText('In progress')).not.toHaveAttribute('data-recall')
  })
})
