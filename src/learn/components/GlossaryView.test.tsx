import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { GlossaryView } from './GlossaryView'
import { testPack } from './__fixtures__/testPack.ts'
import type { LearnPack } from '../domain/packTypes.ts'

const packWithGlossary: LearnPack = {
  ...testPack,
  glossary: [
    { term: 'softmax', owner: 'softmax', line: 'Turns scores into probabilities that sum to one.' },
    { term: 'attention', owner: 'attention', line: 'Weighted averaging of other tokens.' },
    { term: 'matmul', owner: 'matmul', line: 'Matrix multiplication, the core linear-algebra op.' },
  ],
} as unknown as LearnPack

describe('GlossaryView', () => {
  it('lists every term alphabetically with its one-line de-confusion', () => {
    render(<GlossaryView pack={packWithGlossary} onSelectConcept={vi.fn()} />)
    const terms = screen.getAllByText(/^(softmax|attention|matmul)$/).map((el) => el.textContent)
    expect(terms).toEqual(['attention', 'matmul', 'softmax'])
    expect(screen.getByText(/Weighted averaging of other tokens/)).toBeInTheDocument()
  })

  it('shows the owning concept title next to each term', () => {
    render(<GlossaryView pack={packWithGlossary} onSelectConcept={vi.fn()} />)
    expect(screen.getByText('Scaled dot-product attention')).toBeInTheDocument()
  })

  it('filters by the search box, matching the term', async () => {
    const user = userEvent.setup()
    render(<GlossaryView pack={packWithGlossary} onSelectConcept={vi.fn()} />)
    await user.type(screen.getByLabelText('Search glossary'), 'atten')
    expect(screen.getByText('attention')).toBeInTheDocument()
    expect(screen.queryByText('softmax')).not.toBeInTheDocument()
  })

  it('filters by the search box, matching the de-confusion line', async () => {
    const user = userEvent.setup()
    render(<GlossaryView pack={packWithGlossary} onSelectConcept={vi.fn()} />)
    await user.type(screen.getByLabelText('Search glossary'), 'linear-algebra')
    expect(screen.getByText('matmul')).toBeInTheDocument()
    expect(screen.queryByText('softmax')).not.toBeInTheDocument()
  })

  it('opens the owning concept when a term is clicked', async () => {
    const user = userEvent.setup()
    const onSelectConcept = vi.fn()
    render(<GlossaryView pack={packWithGlossary} onSelectConcept={onSelectConcept} />)
    await user.click(screen.getByText('softmax'))
    expect(onSelectConcept).toHaveBeenCalledWith('softmax')
  })

  it('shows an empty state when the pack has no glossary yet', () => {
    render(<GlossaryView pack={testPack} onSelectConcept={vi.fn()} />)
    expect(screen.getByText(/glossary isn't built into this pack yet/)).toBeInTheDocument()
  })

  it('shows a "no matches" empty state when the query matches nothing', async () => {
    const user = userEvent.setup()
    render(<GlossaryView pack={packWithGlossary} onSelectConcept={vi.fn()} />)
    await user.type(screen.getByLabelText('Search glossary'), 'zzzznomatch')
    expect(screen.getByText('No matches.')).toBeInTheDocument()
  })
})
