import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LatestAsyncState } from '../app/useLatestAsync'
import { AsyncState } from './AsyncState'
import { EmptyState } from './FormAtoms'

function renderRows(state: LatestAsyncState<string[]>, retry = vi.fn()) {
  render(
    <AsyncState load={{ state, retry }} what="the rows" isEmpty={(rows) => rows.length === 0} empty={<EmptyState>No rows</EmptyState>}>
      {(rows) => <ul>{rows.map((row) => <li key={row}>{row}</li>)}</ul>}
    </AsyncState>,
  )
  return retry
}

describe('AsyncState (#8)', () => {
  it('shows the progress indicator while the load runs, never the empty state', () => {
    renderRows({ phase: 'loading' })
    expect(screen.getByRole('status', { name: 'Loading the rows…' })).toBeInTheDocument()
    expect(screen.queryByText('No rows')).toBeNull()
  })

  it('shows why the load is unavailable with Retry, which retries', () => {
    const retry = renderRows({ phase: 'unavailable', reason: 'disk gone' })
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the rows: disk gone")
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('shows the empty state for an empty value and the content otherwise', () => {
    renderRows({ phase: 'ready', value: [] })
    expect(screen.getByText('No rows')).toHaveClass('dock-empty')
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('renders the ready value through its render function', () => {
    renderRows({ phase: 'ready', value: ['a', 'b'] })
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['a', 'b'])
    expect(screen.queryByText('No rows')).toBeNull()
  })
})
