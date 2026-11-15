import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryStorage } from '../domain/__fixtures__/memoryStorage'
import { ConceptReadTab } from './ConceptReadTab'
import { testPack } from './__fixtures__/testPack.ts'
import type { PackConcept } from '../domain/packTypes.ts'
import { at } from '../../test/at';

const baseConcept = testPack.concepts[0] // softmax

const v8Concept = {
  ...baseConcept,
  sentence: 'Softmax turns scores into probabilities that sum to one.',
  picture:
    'Like slicing a pie by how loud each guest shouts. Breaks down where: one very loud guest takes nearly the whole pie.',
  how: '$$p_i = \\dfrac{e^{z_i}}{\\sum_j e^{z_j}}$$\n\nIn words: exponentiate each score, then divide by the total.',
  workedExample: 'z = [2, 1, 0] gives p ≈ [0.67, 0.24, 0.09].\n\n```python check\nassert True\n```',
  nameNote: "- **softmax**: \"soft\" because it never fully commits to one winner, unlike a hard max.",
  tier: 'core',
} as unknown as PackConcept

function renderTab(concept: PackConcept) {
  return render(
    <ConceptReadTab
      concept={concept}
      cards={[]}
      showCardsInline
      cardsExpanded={false}
      onToggleCardsExpanded={vi.fn()}
      onOpenCard={vi.fn()}
    />,
  )
}

describe('ConceptReadTab', () => {
  it('renders the v8 sections in order: sentence, Picture it, How it works, Worked example, The name', () => {
    renderTab(v8Concept)
    const root = document.querySelector('.learn-concept-read-tab') as HTMLElement
    const headings = Array.from(root.querySelectorAll('h3')).map((h) => h.textContent)
    expect(headings).toEqual(['Picture it', 'How it works', 'Worked example', 'The name'])
    expect(screen.getByText(/Softmax turns scores into probabilities/)).toBeInTheDocument()

    // The sentence renders before the Picture it callout, which renders before How it works, etc.
    const order = [
      '.learn-concept-sentence',
      '.learn-concept-callout-picture',
      '.learn-concept-how',
      '.learn-concept-worked-example',
      '.learn-concept-callout-name',
    ].map((selector) => root.querySelector(selector))
    const positions = order.map((el) => (el ? Array.from(root.children).indexOf(el as Element) : -1))
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    expect(positions.every((p) => p >= 0)).toBe(true)
  })

  it('has no "Going deeper" section', () => {
    renderTab(v8Concept)
    expect(screen.queryByText(/Going deeper/i)).not.toBeInTheDocument()
  })

  it('styles "Breaks down where" as a quieter aside inside Picture it', () => {
    renderTab(v8Concept)
    const aside = document.querySelector('.learn-concept-picture-breaks-down') as HTMLElement
    expect(aside.textContent).toMatch(/^Breaks down where:/)
    const analogy = document.querySelector('.learn-concept-picture-analogy') as HTMLElement
    expect(analogy.textContent).not.toMatch(/Breaks down where/)
  })

  it('styles "In words" as a plain-language gloss beneath the formula', () => {
    renderTab(v8Concept)
    const gloss = document.querySelector('.learn-concept-how-in-words') as HTMLElement
    expect(gloss.textContent).toMatch(/^In words:/)
    // The formula renders through KaTeX, separately from the gloss paragraph.
    const formula = document.querySelector('.learn-concept-how-formula') as HTMLElement
    expect(formula.querySelectorAll('.katex').length).toBeGreaterThan(0)
  })

  it('boxes the worked example and never shows its hidden check block', () => {
    renderTab(v8Concept)
    expect(document.querySelector('.learn-concept-worked-example')).toBeInTheDocument()
    expect(screen.getByText(/gives p/)).toBeInTheDocument()
    expect(screen.queryByText(/assert True/)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('python check')
  })

  it('bolds each term in "The name"', () => {
    renderTab(v8Concept)
    const nameSection = document.querySelector('.learn-concept-callout-name') as HTMLElement
    expect(nameSection.querySelector('strong')?.textContent).toBe('softmax')
  })

  it('shows only the year and paper chips (no separate name chip)', () => {
    renderTab(v8Concept)
    expect(screen.getByRole('button', { name: '1990' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: "Why it's called that" })).not.toBeInTheDocument()
  })


  it('still shows the concept\'s own card questions before any cards exist yet', async () => {
    const concept = testPack.concepts.find((item) => item.cards.length > 0)!
    render(
      <ConceptReadTab concept={concept} cards={[]} showCardsInline cardsExpanded onToggleCardsExpanded={vi.fn()} onOpenCard={vi.fn()} />,
    )
    const section = document.querySelector('.learn-concept-cards-section') as HTMLElement
    expect(section.textContent).toContain('Who introduced')
  })

  it('shows the warm-up slot first (M3)', () => {
    render(
      <ConceptReadTab
        concept={v8Concept}
        cards={[]}
        warmUp={<div data-testid="warm-up">warm</div>}
        showCardsInline
        cardsExpanded={false}
        onToggleCardsExpanded={vi.fn()}
        onOpenCard={vi.fn()}
      />,
    )
    const root = document.querySelector('.learn-concept-read-tab') as HTMLElement
    expect(root.firstElementChild).toBe(screen.getByTestId('warm-up'))
  })

  it('marks leeches in the card list (M4)', () => {
    render(
      <ConceptReadTab
        concept={v8Concept}
        cards={[
          { id: 'card_1', front: 'Who?', back: 'Bridle.', lapses: 9 },
          { id: 'card_2', front: 'What?', back: 'Probabilities.', lapses: 1 },
        ]}
        showCardsInline
        cardsExpanded
        onToggleCardsExpanded={vi.fn()}
        onOpenCard={vi.fn()}
      />,
    )
    expect(screen.getByText('leech · missed 9×')).toBeInTheDocument()
    expect(screen.getAllByText(/leech/)).toHaveLength(1)
  })
})

describe('ConceptReadTab: PLAN §16 learning aids', () => {
  beforeEach(() => vi.stubGlobal('localStorage', new MemoryStorage()))
  afterEach(() => vi.unstubAllGlobals())

  const aided = {
    ...v8Concept,
    workedExample: 'Scores: mat 2, rug 1.\nExponentials: 7.39, 2.72.\nProbabilities: 0.73, 0.27.',
    why: 'It turns scores into probabilities.',
    pretest: { question: 'Do probabilities change if you add 100 to every score?', answer: 'No; the constant cancels.' },
    mistake: { wrong: 'Softmax keeps only the largest score.', right: 'Every score gets a share; the largest gets the most.' },
  } as unknown as PackConcept

  it('shows why this matters first', () => {
    renderTab(aided)
    expect(screen.getByText('It turns scores into probabilities.')).toBeInTheDocument()
  })

  it('reveals the worked example one step at a time, or all at once', async () => {
    const user = userEvent.setup()
    renderTab(aided)
    expect(screen.getByText('Scores: mat 2, rug 1.')).toBeInTheDocument()
    expect(screen.queryByText('Exponentials: 7.39, 2.72.')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Next step (1 of 3)' }))
    expect(screen.getByText('Exponentials: 7.39, 2.72.')).toBeInTheDocument()
    expect(screen.queryByText('Probabilities: 0.73, 0.27.')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.getByText('Probabilities: 0.73, 0.27.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Next step/ })).toBeNull()
  })

  it('"Always show all steps" is remembered on this device', async () => {
    const user = userEvent.setup()
    const { unmount } = renderTab(aided)
    await user.click(screen.getByRole('button', { name: 'Always show all steps' }))
    unmount()
    renderTab(aided)
    expect(screen.getByText('Probabilities: 0.73, 0.27.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reveal step by step' })).toBeInTheDocument()
  })

  it('asks the question before the page and shows your guess next to the answer at the end', async () => {
    const user = userEvent.setup()
    renderTab(aided)
    const before = screen.getByRole('region', { name: 'Before you read' })
    expect(before).toHaveTextContent('Do probabilities change if you add 100 to every score?')
    expect(before).not.toHaveTextContent('No; the constant cancels.')
    await user.type(screen.getByLabelText(/Your guess/), 'Yes, they grow')
    const answer = screen.getByRole('region', { name: 'Before you read: the answer' })
    expect(answer).toHaveTextContent('You guessed: Yes, they grow')
    expect(answer).toHaveTextContent('Answer: No; the constant cancels.')
  })

  it('names a common mistake after How it works, then corrects it', () => {
    renderTab(aided)
    const mistake = screen.getByRole('region', { name: 'Common mistake' })
    expect(mistake).toHaveTextContent("It's tempting to think: Softmax keeps only the largest score.")
    expect(mistake).toHaveTextContent('Actually: Every score gets a share; the largest gets the most.')
  })
})

describe('ConceptReadTab: outside explainers (PLAN §20)', () => {
  beforeEach(() => vi.stubGlobal('localStorage', new MemoryStorage()))
  afterEach(() => vi.unstubAllGlobals())

  it('links each explainer in a new window with its kind, author and note', () => {
    renderTab({
      ...v8Concept,
      explainers: [{ title: 'Softmax, visually', by: 'A Teacher', url: 'https://example.org/softmax', kind: 'interactive', note: 'Drag the scores and watch the shares move.' }],
    } as unknown as PackConcept)
    const section = screen.getByRole('region', { name: 'Learn more elsewhere' })
    const link = within(section).getByRole('link', { name: 'Softmax, visually' })
    expect(link).toHaveAttribute('href', 'https://example.org/softmax')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(section).toHaveTextContent('Interactive · A Teacher')
    expect(section).toHaveTextContent('Drag the scores and watch the shares move.')
  })

  it('has no section when the page lists none', () => {
    renderTab(v8Concept)
    expect(screen.queryByRole('region', { name: 'Learn more elsewhere' })).toBeNull()
  })
})

describe('ConceptReadTab: "This confused me" (PLAN §17 item 2)', () => {
  beforeEach(() => vi.stubGlobal('localStorage', new MemoryStorage()))
  afterEach(() => vi.unstubAllGlobals())

  it('puts a toggle after each passage and reports the section and text', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    const flagged = new Set<string>(['In one sentence'])
    render(
      <ConceptReadTab
        concept={v8Concept}
        cards={[]}
        showCardsInline={false}
        cardsExpanded={false}
        onToggleCardsExpanded={() => {}}
        onOpenCard={() => {}}
        confusion={{ isFlagged: (section) => flagged.has(section), onToggle }}
      />,
    )
    const buttons = screen.getAllByRole('button', { name: 'This confused me' })
    expect(buttons.length).toBeGreaterThan(2)
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true')
    expect(buttons[0]).toHaveTextContent('Flagged')
    await user.click(at(buttons, 1))
    expect(onToggle).toHaveBeenCalledWith('Picture it', expect.any(String))
  })
})

describe('ConceptReadTab: "Don\'t confuse" (PLAN §17 item 4)', () => {
  beforeEach(() => vi.stubGlobal('localStorage', new MemoryStorage()))
  afterEach(() => vi.unstubAllGlobals())

  it('asks the question first and shows the difference on a tap', async () => {
    const user = userEvent.setup()
    render(
      <ConceptReadTab
        concept={v8Concept}
        cards={[]}
        showCardsInline={false}
        cardsExpanded={false}
        onToggleCardsExpanded={() => {}}
        onOpenCard={() => {}}
        contrasts={[{ id: 'softmax-vs-sigmoid', a: 'softmax', b: 'sigmoid', pages: ['softmax'], owner: 'softmax', question: 'What is the difference?', answer: 'A row versus one score.' }]}
      />,
    )
    const region = screen.getByRole('region', { name: "Don't confuse" })
    expect(region).toHaveTextContent('softmax vs sigmoid: What is the difference?')
    expect(region).not.toHaveTextContent('A row versus one score.')
    await user.click(screen.getByRole('button', { name: 'Show the difference' }))
    expect(region).toHaveTextContent('A row versus one score.')
  })
})
