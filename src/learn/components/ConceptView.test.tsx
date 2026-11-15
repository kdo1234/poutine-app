import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ConceptView } from './ConceptView'
import { testPack } from './__fixtures__/testPack.ts'
import { at } from '../../test/at';

/** Mimics a real container: keeps ConceptView mounted while swapping `concept` via local state. */
function Host({ initialId, onMarkKnown }: { initialId: string; onMarkKnown: () => void }) {
  const [conceptId, setConceptId] = useState(initialId)
  const concept = testPack.concepts.find((item) => item.id === conceptId)!
  return (
    <ConceptView
      pack={testPack}
      concept={concept}
      status="not-started"
      cards={[]}
      deviceClass="mac"
      onNavigateConcept={setConceptId}
      onMarkKnown={onMarkKnown}
      onOpenCard={vi.fn()}
    />
  )
}

describe('ConceptView', () => {
  it('renders the header, position, and needed-for chain', () => {
    render(
      <ConceptView
        pack={testPack}
        concept={at(testPack.concepts, 1)} // matmul, pulled in by attention
        status="not-started"
        cards={[]}
        deviceClass="mac"
        onNavigateConcept={vi.fn()}
        onMarkKnown={vi.fn()}
        onOpenCard={vi.fn()}
      />,
    )
    expect(screen.getByText('Matrix multiplication')).toBeInTheDocument()
    expect(screen.getByText('Step 2 · 2 of 3')).toBeInTheDocument()
    expect(screen.getByText('Needed for: Scaled dot-product attention')).toBeInTheDocument()
  })

  it('shows the concept\'s own card questions before any cards exist yet', async () => {
    const user = userEvent.setup()
    const concept = testPack.concepts.find((item) => item.cards.length > 0)!
    render(
      <ConceptView
        pack={testPack}
        concept={concept}
        status="not-started"
        cards={[]}
        deviceClass="mac"
        onNavigateConcept={vi.fn()}
        onMarkKnown={vi.fn()}
        onOpenCard={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: `Show cards (${concept.cards.length})` }))

    // Card faces render as markdown (KaTeX included), so assert on the section's text rather than
    // whole-node matches: `$…$` becomes KaTeX markup and `*softmax*` becomes an <em>.
    const section = document.querySelector('.learn-concept-cards-section') as HTMLElement
    expect(section.textContent).toContain('Who introduced')
    expect(section.textContent).toContain('numerically stable')
    expect(section.querySelectorAll('.katex').length).toBeGreaterThan(0)
    expect(section.textContent).toMatch(/join your review queue once you finish/)
  })

  it('defaults to the Read tab', () => {
    render(
      <ConceptView pack={testPack} concept={at(testPack.concepts, 0)} status="not-started" cards={[]} deviceClass="mac" onNavigateConcept={vi.fn()} onMarkKnown={vi.fn()} onOpenCard={vi.fn()} />,
    )
    expect(screen.getByRole('tab', { name: 'Read' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Explains Softmax.')).toBeInTheDocument()
  })

  it('the pager sits in the header and lands the next concept on its Read tab', async () => {
    const user = userEvent.setup()
    render(<Host initialId="softmax" onMarkKnown={vi.fn()} />)

    // The pager lives in the header, beside "I already know this".
    const header = document.querySelector('.learn-concept-header') as HTMLElement
    const next = within(header).getByRole('button', { name: /^Next: Matrix multiplication$/ })

    await user.click(screen.getByRole('tab', { name: 'See' }))
    expect(screen.getByRole('tab', { name: 'See' })).toHaveAttribute('aria-selected', 'true')

    await user.click(next)

    expect(await screen.findByText('Matrix multiplication')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Read' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'See' })).toHaveAttribute('aria-selected', 'false')
  })

  it('calls onMarkKnown from "I already know this"', async () => {
    const user = userEvent.setup()
    const onMarkKnown = vi.fn()
    render(
      <ConceptView pack={testPack} concept={at(testPack.concepts, 0)} status="not-started" cards={[]} deviceClass="mac" onNavigateConcept={vi.fn()} onMarkKnown={onMarkKnown} onOpenCard={vi.fn()} />,
    )
    await user.click(screen.getByText('I already know this'))
    expect(onMarkKnown).toHaveBeenCalled()
  })

  it('disables "I already know this" once the concept is done', () => {
    render(
      <ConceptView pack={testPack} concept={at(testPack.concepts, 0)} status="done" cards={[]} deviceClass="mac" onNavigateConcept={vi.fn()} onMarkKnown={vi.fn()} onOpenCard={vi.fn()} />,
    )
    expect(screen.getByRole('button', { name: 'I already know this' })).toBeDisabled()
  })

  it('shows the "you are here" pipeline strip in the header, matching the concept\'s step', () => {
    render(
      // softmax has step: 1 -> station "tokens" (PLAN.md §12.3/pipelineStations.ts).
      <ConceptView pack={testPack} concept={at(testPack.concepts, 0)} status="not-started" cards={[]} deviceClass="mac" onNavigateConcept={vi.fn()} onMarkKnown={vi.fn()} onOpenCard={vi.fn()} />,
    )
    const header = document.querySelector('.learn-concept-header') as HTMLElement
    const current = header.querySelector('.learn-pipeline-station-current') as HTMLElement
    expect(current.textContent).toBe('tokens')
  })

  it('shows the step recap on the last page of a step, and nowhere else', () => {
    render(<Host initialId="softmax" onMarkKnown={vi.fn()} />)
    const recap = screen.getByRole('region', { name: 'Step 1 recap' })
    expect(within(recap).getByText('Scores become probabilities.')).toBeInTheDocument()
    expect(within(recap).getByText('Which earlier tokens matter?')).toBeInTheDocument()
    expect(within(recap).getByText('Next: Step 2 · Attention')).toBeInTheDocument()
  })

  it('shows no recap mid-step', () => {
    render(<Host initialId="matmul" onMarkKnown={vi.fn()} />)
    expect(screen.queryByRole('region', { name: /recap/ })).toBeNull()
  })

  it("shows a glossary tooltip for another page's term at its first use, linking to that page", async () => {
    const onNavigate = vi.fn()
    const pack = {
      ...testPack,
      glossary: [{ term: 'matrix multiplication', owner: 'matmul', line: 'Rows times columns, summed.' }],
    }
    const concept = { ...at(testPack.concepts, 0), sentence: 'Uses matrix multiplication, then matrix multiplication again.' }
    render(
      <ConceptView pack={pack} concept={concept} status="not-started" cards={[]} deviceClass="mac" onNavigateConcept={onNavigate} onMarkKnown={vi.fn()} onOpenCard={vi.fn()} />,
    )
    const terms = screen.getAllByRole('button', { name: /glossary$/ })
    expect(terms).toHaveLength(1)
    await userEvent.hover(at(terms, 0))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Rows times columns, summed.')
    await userEvent.click(screen.getByRole('button', { name: 'Explained in: Matrix multiplication' }))
    expect(onNavigate).toHaveBeenCalledWith('matmul')
  })

  it('on a phone, folds the "Needed for" chain into one line that expands on tap (PLAN §16.2 item 9)', async () => {
    render(
      <ConceptView
        pack={testPack}
        concept={at(testPack.concepts, 1)}
        status="not-started"
        cards={[]}
        deviceClass="iphone"
        onNavigateConcept={vi.fn()}
        onMarkKnown={vi.fn()}
        onOpenCard={vi.fn()}
      />,
    )
    const folded = screen.getByRole('button', { name: 'Needed for 1 page ▸' })
    expect(screen.queryByText(/^Needed for: /)).toBeNull()
    await userEvent.setup().click(folded)
    expect(screen.getByText(/^Needed for: /)).toBeInTheDocument()
  })
})
