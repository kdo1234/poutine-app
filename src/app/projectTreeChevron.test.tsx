// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { projectTreeChevron } from './projectTreeChevron'

describe('projectTreeChevron', () => {
  it('a childless row gets a blank chevron that does nothing', () => {
    const { container } = render(<>{projectTreeChevron('p1', false, false, vi.fn())}</>)
    expect(container.querySelector('.project-tree-chevron')?.children.length).toBe(0)
  })

  it('a parent row toggles its own id and says whether it is expanded', () => {
    const toggle = vi.fn()
    const { container } = render(<>{projectTreeChevron('p1', true, true, toggle)}</>)
    const chevron = container.querySelector('.project-tree-chevron') as HTMLElement
    expect(chevron.dataset.expanded).toBe('false')
    fireEvent.click(chevron)
    expect(toggle).toHaveBeenCalledWith('p1')
  })
})
