import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LearnCardsTab } from './LearnCardsTab'

const query = vi.hoisted(() => vi.fn())
vi.mock('../../app/readModelListRows', () => ({ queryReadModelListRows: query }))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('../../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}), useOptionalNavigation: () => null }))
vi.mock('../../app/contexts/RecordActionsContextHooks', () => ({ useRecordActions: () => ({ crud: { create: vi.fn() }, cardCreateFromCapture: vi.fn() }) }))

describe('LearnCardsTab', () => {
  beforeEach(() => {
    query.mockReset()
    query.mockReturnValue({ rows: [{ id: 'card_1', front: 'Capital?', back: 'Paris', tags: [], archived: true }] })
  })

  it('Show archived asks for withArchived', () => {
    render(<LearnCardsTab />)
    expect(query).toHaveBeenLastCalledWith(null, expect.objectContaining({ filters: { archive: 'active' } }))
    fireEvent.click(screen.getByLabelText('Show archived'))
    expect(query).toHaveBeenLastCalledWith(null, expect.objectContaining({ filters: { archive: 'withArchived' } }))
  })

  it('an archived card says so after its link', () => {
    render(<LearnCardsTab />)
    expect(screen.getByText('Archived').tagName).toBe('SMALL')
  })
})
