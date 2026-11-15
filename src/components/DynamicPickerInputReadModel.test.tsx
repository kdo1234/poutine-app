import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { testReadModelView } from '../test/readModelTestClient'
import { createReferenceSearches } from '../app/referenceOptionSearch'
import type { ObjectReferenceSearch } from '../app/objectLinkSearch'
import { DynamicPickerInput } from './DynamicPickerInput'

function TeamPicker({ search, onReferenceSelect }: { search: ObjectReferenceSearch; onReferenceSelect: (reference: ResolvedObjectReference) => void }) {
  const [value, setValue] = useState('')
  return <DynamicPickerInput aria-label="Team" value={value} referenceSearch={search} onReferenceSelect={onReferenceSelect} onChange={setValue} />
}

describe('DynamicPickerInput read-model search', () => {
  it('offers a kind with no loaded options (team) from the read model, debounced, and reports the pick', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        createBlankObjectRecord('team', { id: 'team_platform', name: 'Platform' }),
        createBlankObjectRecord('team', { id: 'team_design', name: 'Design' }),
      ],
    })
    const searches = createReferenceSearches(testReadModelView(index))
    const search = vi.fn(searches.forKind('team'))
    const onReferenceSelect = vi.fn()
    const user = userEvent.setup()
    render(<TeamPicker search={search} onReferenceSelect={onReferenceSelect} />)

    await user.type(screen.getByLabelText('Team'), 'plat')
    const option = await screen.findByRole('option', { name: 'Platform' })
    expect(screen.queryByRole('option', { name: 'Design' })).not.toBeInTheDocument()
    // Debounced: typing four characters did not run four searches.
    expect(search.mock.calls.filter(([query]) => query === 'p' || query === 'pl' || query === 'pla').length).toBeLessThan(3)

    await user.click(option)
    await waitFor(() => expect(onReferenceSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'team_platform' })))
  })
})
