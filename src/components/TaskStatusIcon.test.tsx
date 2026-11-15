import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TaskStatusIcon } from './TaskStatusIcon'

describe('TaskStatusIcon', () => {
  it('shows an empty square for new tasks', () => {
    const { container } = render(<TaskStatusIcon status="new" />)

    expect(container.querySelector('.lucide-square')).toBeInTheDocument()
  })

  it('shows a square dot for open tasks', () => {
    const { container } = render(<TaskStatusIcon status="open" />)

    expect(container.querySelector('.lucide-square-dot')).toBeInTheDocument()
  })

  it('does not treat display labels as status values', () => {
    const { container } = render(<TaskStatusIcon status="not-open" />)

    expect(container.querySelector('.lucide-square')).toBeInTheDocument()
  })

  it('shows a square check for done tasks', () => {
    const { container } = render(<TaskStatusIcon status="done" />)

    expect(container.querySelector('.lucide-square-check')).toBeInTheDocument()
  })
})
