import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { LearnPack, PackRebuild } from '../domain/packTypes'
import type { KernelClient } from '../kernel/kernelClient'
import { RebuildView } from './RebuildView'

vi.mock('../../components/lazyEditors', () => ({
  CodeTextEditor: ({ value, onChange, ariaLabel }: { value: string; onChange?: (value: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange?.(event.currentTarget.value)} />
  ),
}))

const rebuild: PackRebuild = {
  id: 'quantize',
  phase: 4,
  title: 'Quantize a block of weights',
  pages: ['weight-quantization'],
  owner: 'weight-quantization',
  hints: ['First hint.', 'Second hint.'],
  prompt: 'From memory, write `quantize`.',
  starter: 'def quantize(w):\n    pass\n',
  solution: 'def quantize(w):\n    return w\n',
  test: 'assert quantize(1) == 1',
}
const pack = { concepts: [{ id: 'weight-quantization', title: 'Weight quantization' }] } as unknown as LearnPack

function kernelReturning(...results: Array<{ passed: boolean; message?: string }>) {
  const test = vi.fn()
  for (const result of results) test.mockResolvedValueOnce({ ...result, ms: 1 })
  return { kernel: { test } as unknown as KernelClient, test }
}

describe('RebuildView (PLAN §17 item 5)', () => {
  it('starts blank, unlocks hints one at a time, and records a pass with the hints used', async () => {
    const user = userEvent.setup()
    const { kernel, test } = kernelReturning({ passed: true })
    const onRecord = vi.fn(async () => true)
    render(<RebuildView pack={pack} rebuild={rebuild} kernel={kernel} done={false} onOpenConcept={() => {}} onRecord={onRecord} />)
    expect(screen.getByLabelText('Your code')).toHaveValue(rebuild.starter)
    expect(screen.getByRole('button', { name: 'Show solution' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Hint (1 of 2)' }))
    expect(screen.getByRole('list', { name: 'Hints' })).toHaveTextContent('First hint.')
    expect(screen.queryByText('Second hint.')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(test).toHaveBeenCalledWith('rebuild:quantize', rebuild.starter, rebuild.test)
    await waitFor(() => expect(onRecord).toHaveBeenCalledWith({ passed: true, hintsUsed: 1, sawSolution: false }))
    expect(screen.getByRole('status')).toHaveTextContent('Rebuilt, with hints.')
  })

  it('shows the solution only after a try, and records that as a miss', async () => {
    const user = userEvent.setup()
    const { kernel } = kernelReturning({ passed: false, message: 'quantize returned None' })
    const onRecord = vi.fn(async () => true)
    render(<RebuildView pack={pack} rebuild={rebuild} kernel={kernel} done onOpenConcept={() => {}} onRecord={onRecord} />)
    expect(screen.getByText(/You've rebuilt this before/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Check' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('quantize returned None')
    await user.click(screen.getByRole('button', { name: 'Show solution' }))
    expect(screen.getByRole('region', { name: 'Solution' })).toHaveTextContent('return w')
    expect(onRecord).toHaveBeenCalledWith({ passed: false, hintsUsed: 0, sawSolution: true })
  })
})
