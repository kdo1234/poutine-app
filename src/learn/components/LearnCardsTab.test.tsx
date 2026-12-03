import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LearnCardsTab } from './LearnCardsTab'

const query = vi.hoisted(() => vi.fn())
const create = vi.hoisted(() => vi.fn())
vi.mock('../../app/readModelListRows', () => ({ queryReadModelListRows: query }))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('../../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}), useOptionalNavigation: () => null }))
vi.mock('../../app/contexts/RecordActionsContextHooks', () => ({ useRecordActions: () => ({ crud: { create }, cardCreateFromCapture: vi.fn() }) }))

describe('LearnCardsTab', () => {
  beforeEach(() => {
    query.mockReset()
    create.mockReset()
    query.mockReturnValue({ rows: [{ id: 'card_1', front: 'Capital?', back: 'Paris', tags: [], archived: true }] })
  })

  it('Show archived asks for withArchived', () => {
    render(<LearnCardsTab workspaceReady />)
    expect(query).toHaveBeenLastCalledWith(null, expect.objectContaining({ filters: { archive: 'active' } }))
    fireEvent.click(screen.getByLabelText('Show archived'))
    expect(query).toHaveBeenLastCalledWith(null, expect.objectContaining({ filters: { archive: 'withArchived' } }))
  })

  it('an archived card says so after its link', () => {
    render(<LearnCardsTab workspaceReady />)
    expect(screen.getByText('Archived').tagName).toBe('SMALL')
  })

  it('New card stays disabled until the workspace is ready', () => {
    const { rerender } = render(<LearnCardsTab workspaceReady={false} />)
    const button = screen.getByRole('button', { name: 'New card' })
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(create).not.toHaveBeenCalled()
    rerender(<LearnCardsTab workspaceReady />)
    fireEvent.click(screen.getByRole('button', { name: 'New card' }))
    expect(create).toHaveBeenCalledWith('card')
  })
})
