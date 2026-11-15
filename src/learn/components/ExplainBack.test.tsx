import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ExplainBack } from './ExplainBack'

const page = { title: 'Softmax', sentence: 'Turns scores into probabilities.', how: 'exp, then divide.', keyPoints: ['Exponentiate, then divide', 'Largest gets most'] }

async function explain(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/In two sentences/), 'You exponentiate and divide by the sum.')
  await user.click(screen.getByRole('button', { name: 'Check my explanation' }))
}

describe('ExplainBack (PLAN §16.1 item 3)', () => {
  it('asks the model, marks each key point, and saves with the matching grade', async () => {
    const user = userEvent.setup()
    const askModel = vi.fn().mockResolvedValue('{"covered": [true, false], "correction": ""}')
    const onSave = vi.fn().mockResolvedValue(true)
    render(<ExplainBack slug="softmax" page={page} askModel={askModel} onSave={onSave} />)
    await explain(user)
    expect(askModel).toHaveBeenCalledWith(expect.stringContaining('1. Exponentiate, then divide'))
    expect(await screen.findByText(/Saved\. This comes back in review/)).toBeInTheDocument()
    expect(onSave).toHaveBeenCalledWith('You exponentiate and divide by the sum.', 'good')
    const points = screen.getByRole('list', { name: 'Key points' })
    expect(points).toHaveTextContent('✓ Exponentiate, then divide')
    expect(points).toHaveTextContent('✗ Largest gets most')
  })

  it('shows the model’s correction', async () => {
    const user = userEvent.setup()
    render(<ExplainBack slug="softmax" page={page} askModel={vi.fn().mockResolvedValue('{"covered": [true, true], "correction": "It is not a hard max."}')} onSave={vi.fn().mockResolvedValue(true)} />)
    await explain(user)
    expect(await screen.findByText('It is not a hard max.')).toBeInTheDocument()
  })

  it('falls back to self-grading when the model is unavailable', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue(true)
    render(<ExplainBack slug="softmax" page={page} askModel={vi.fn().mockRejectedValue(new Error('offline'))} onSave={onSave} />)
    await explain(user)
    expect(await screen.findByText(/isn't available right now/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Partly' }))
    expect(onSave).toHaveBeenCalledWith('You exponentiate and divide by the sum.', 'good')
  })

  it('falls back to self-grading when the reply can’t be read, or there is no model', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<ExplainBack slug="softmax" page={page} askModel={vi.fn().mockResolvedValue('sorry, no json')} onSave={vi.fn()} />)
    await explain(user)
    expect(await screen.findByText(/couldn't be read/)).toBeInTheDocument()
    unmount()
    render(<ExplainBack slug="softmax" page={page} onSave={vi.fn()} />)
    await explain(user)
    expect(screen.getByRole('group', { name: 'Grade yourself' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Key points' })).toHaveTextContent('Exponentiate, then divide')
  })

  it('stays on writing when the concept changes while Check is in flight, and does not save the old verdict', async () => {
    const user = userEvent.setup()
    let resolveModel: (value: string) => void = () => undefined
    const askModel = vi.fn(() => new Promise<string>((resolve) => { resolveModel = resolve }))
    const onSave = vi.fn().mockResolvedValue(true)
    const nextPage = { title: 'ReLU', sentence: 'A rectifier.', how: 'max(0, x).', keyPoints: ['Zero below zero'] }
    const { rerender } = render(<ExplainBack slug="softmax" page={page} askModel={askModel} onSave={onSave} />)
    await explain(user)
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeInTheDocument()
    rerender(<ExplainBack slug="relu" page={nextPage} askModel={askModel} onSave={onSave} />)
    expect(screen.getByRole('button', { name: 'Check my explanation' })).toBeDisabled()
    await act(async () => {
      resolveModel('{"covered": [true], "correction": "old verdict"}')
    })
    expect(screen.getByRole('button', { name: 'Check my explanation' })).toBeInTheDocument()
    expect(screen.queryByText('old verdict')).not.toBeInTheDocument()
    expect(screen.queryByText(/Saved\. This comes back in review/)).not.toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByLabelText(/what is ReLU/)).toHaveValue('')
  })

  it('says so when saving fails, and keeps the grade buttons', async () => {
    const user = userEvent.setup()
    render(<ExplainBack slug="softmax" page={page} onSave={vi.fn().mockResolvedValue(false)} />)
    await explain(user)
    await user.click(screen.getByRole('button', { name: 'Got it' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save your explanation")
    expect(screen.getByRole('group', { name: 'Grade yourself' })).toBeInTheDocument()
  })
})
