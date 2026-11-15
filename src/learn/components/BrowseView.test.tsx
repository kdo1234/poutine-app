import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { BrowseView } from './BrowseView'
import { testPack } from './__fixtures__/testPack.ts'
import type { MasteryState } from '../domain/mastery.ts'

const statusFor = (): MasteryState => 'not-started'

describe('BrowseView', () => {
  it('lists every concept with no query', () => {
    render(<BrowseView pack={testPack} statusFor={statusFor} onSelectConcept={vi.fn()} />)
    expect(screen.getByText('Softmax')).toBeInTheDocument()
    expect(screen.getByText('Matrix multiplication')).toBeInTheDocument()
    expect(screen.getByText('Scaled dot-product attention')).toBeInTheDocument()
  })

  it('filters results by search query', async () => {
    const user = userEvent.setup()
    render(<BrowseView pack={testPack} statusFor={statusFor} onSelectConcept={vi.fn()} />)
    await user.type(screen.getByLabelText('Search concepts'), 'vaswani')
    expect(screen.getByText('Scaled dot-product attention')).toBeInTheDocument()
    expect(screen.queryByText('Softmax')).not.toBeInTheDocument()
  })

  it('shows an empty state when nothing matches', async () => {
    const user = userEvent.setup()
    render(<BrowseView pack={testPack} statusFor={statusFor} onSelectConcept={vi.fn()} />)
    await user.type(screen.getByLabelText('Search concepts'), 'zzzznomatch')
    expect(screen.getByText('No matches.')).toBeInTheDocument()
  })

  it('calls onSelectConcept when a result is clicked', async () => {
    const user = userEvent.setup()
    const onSelectConcept = vi.fn()
    render(<BrowseView pack={testPack} statusFor={statusFor} onSelectConcept={onSelectConcept} />)
    await user.click(screen.getByText('Softmax'))
    expect(onSelectConcept).toHaveBeenCalledWith('softmax')
  })
})
