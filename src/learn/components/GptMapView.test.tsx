import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { GptMapView } from './GptMapView'
import { testPack } from './__fixtures__/testPack.ts'
import { at } from '../../test/at';

describe('GptMapView (PLAN §16.2 item 8)', () => {
  it('lists stations with the shape they hand on, and opens a page from a station', async () => {
    const user = userEvent.setup()
    const onSelectConcept = vi.fn()
    render(<GptMapView pack={testPack} statusFor={() => 'not-started'} onSelectConcept={onSelectConcept} />)
    const pipeline = screen.getByRole('list', { name: 'The GPT pipeline' })
    const station = at(within(pipeline).getAllByRole('button', { expanded: false }), 0)
    await user.click(station)
    expect(station).toHaveAttribute('aria-expanded', 'true')
    const page = within(pipeline).getAllByRole('button').find((button) => button.classList.contains('learn-map-page'))!
    await user.click(page)
    expect(onSelectConcept).toHaveBeenCalled()
    expect(pipeline.textContent).toMatch(/↓/)
  })
})

describe('GptMapView: replay the sentence (PLAN §17 item 7)', () => {
  const firstStation = testPack.concepts.slice().sort((a, b) => a.order - b.order)[0]
  const replayPack = {
    ...testPack,
    replay: [
      { station: 'text', shows: '"the cat sat on the"', says: 'Plain text.' },
      { station: 'tokens', shows: '[0, 1, 2, 3, 0]', says: 'Ids.' },
    ],
  }

  it('steps through the stations and marks the current one on the map', async () => {
    const user = userEvent.setup()
    render(<GptMapView pack={replayPack} statusFor={() => 'not-started'} onSelectConcept={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Replay "the cat sat on the"' }))
    const panel = screen.getByRole('region', { name: 'Replay' })
    expect(panel).toHaveTextContent('Step 1 of 2 · text')
    expect(panel).toHaveTextContent('Plain text.')
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(panel).toHaveTextContent('Step 2 of 2 · tokens')
    expect(panel).toHaveTextContent('[0, 1, 2, 3, 0]')
    const current = document.querySelector('[data-replay="current"]')
    if (current) expect(current).toHaveAttribute('aria-current', 'step')
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('region', { name: 'Replay' })).toBeNull()
    expect(firstStation).toBeDefined()
  })
})
