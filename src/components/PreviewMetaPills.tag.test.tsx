import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { tagMetaItems } from '../domain/objectDockModel'
import { PreviewMetaPills } from './PreviewMetaPills'

describe('PreviewMetaPills tag pills', () => {
  it('makes a tag pill filter the list without opening the row (a span: the row is the one button)', () => {
    const onSelectTag = vi.fn()
    const onRowClick = vi.fn()
    render(<div onClick={onRowClick}><PreviewMetaPills items={tagMetaItems(['garden'])} onSelectTag={onSelectTag} /></div>)
    fireEvent.click(screen.getByTitle('Show only tag garden'))
    expect(onSelectTag).toHaveBeenCalledWith('garden')
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('shows a plain pill where the list cannot filter by tag', () => {
    render(<PreviewMetaPills items={tagMetaItems(['garden'])} />)
    expect(screen.queryByTitle('Show only tag garden')).not.toBeInTheDocument()
    expect(screen.getByText('garden')).toBeInTheDocument()
  })

  it('makes a ^name left in a title a Pick project pill that opens the picker at the pill', () => {
    const onPickProject = vi.fn()
    render(<PreviewMetaPills items={[{ id: 'pick-project', label: 'Pick project ^garden', pickProject: 'garden' }]} onPickProject={onPickProject} />)
    const pill = screen.getByTitle('Pick a project for ^garden')
    fireEvent.click(pill)
    expect(onPickProject).toHaveBeenCalledWith('garden', pill)
  })
})

