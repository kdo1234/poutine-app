import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BackgroundJob } from '../app/types'
import { JobsPanel } from './JobsPanel'

const job = (id: string, type: BackgroundJob['type']): BackgroundJob => ({
  id, type, title: `Job ${id}`, phase: 'running', currentStep: 'step', startedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', log: [],
}) as BackgroundJob

describe('JobsPanel (A8)', () => {
  it('shows Stop on the eval row and none on the routine row', () => {
    render(<JobsPanel backgroundJobs={[job('r', 'routine'), job('e', 'eval')]} jobsPanelRef={{ current: null }} onOpenJob={vi.fn()} onOpenJobJson={vi.fn()} onResume={vi.fn()} onStop={vi.fn()} />)
    expect(screen.queryByText('Job e')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: 'Stop' })).toHaveLength(1)
  })
})
